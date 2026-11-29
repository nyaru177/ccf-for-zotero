import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { readJSONPreference, writeJSONPreference } from "../src/modules/preferenceStore";

const KEY = "extensions.ccf-for-zotero.testSnapshot";
const MANIFEST_KEY = `${KEY}.manifest`;
const CHUNK_LENGTH = 32 * 1024;
const EMPTY = { value: "empty" };
const LARGE = { value: "a".repeat(2 * CHUNK_LENGTH) };
const SMALL = { value: "single-key snapshot" };

function mockPreferences(t: TestContext) {
  const globals = globalThis as any;
  const original = globals.Zotero;
  const prefs = new Map<string, string>();
  const hooks: {
    beforeGet?: (key: string) => void;
    beforeSet?: (key: string) => void;
    beforeClear?: (key: string) => void;
  } = {};
  globals.Zotero = {
    Prefs: {
      get(key: string, global: boolean) {
        assert.equal(global, true);
        hooks.beforeGet?.(key);
        return prefs.get(key) ?? "";
      },
      set(key: string, value: string, global: boolean) {
        assert.equal(global, true);
        hooks.beforeSet?.(key);
        // Simulate strings crossing the preference backend's UTF-8 boundary.
        prefs.set(key, Buffer.from(value).toString());
      },
      clear(key: string, global: boolean) {
        assert.equal(global, true);
        hooks.beforeClear?.(key);
        prefs.delete(key);
      },
    },
  };
  t.after(() => { globals.Zotero = original; });
  return { prefs, hooks };
}

function readManifest(prefs: Map<string, string>) {
  return JSON.parse(prefs.get(MANIFEST_KEY)!) as {
    version: number; generation: number; chunks: number; length: number; checksum: string;
  };
}

function chunkKey(generation: number, index: number) {
  return `${KEY}.gen.${generation}.chunk.${index}`;
}

function seedV1Snapshot(prefs: Map<string, string>) {
  const serialized = JSON.stringify(LARGE);
  const chunks = Math.ceil(serialized.length / CHUNK_LENGTH);
  prefs.set(MANIFEST_KEY, JSON.stringify({ version: 1, chunks, length: serialized.length }));
  for (let index = 0; index < chunks; index++) {
    prefs.set(`${KEY}.chunk.${index}`, serialized.slice(index * CHUNK_LENGTH, (index + 1) * CHUNK_LENGTH));
  }
}

describe("chunked JSON preferences", () => {
  it("reads the manifest even when the single-key value is empty", (t) => {
    const { prefs } = mockPreferences(t);
    writeJSONPreference(KEY, LARGE);
    const manifest = readManifest(prefs);
    assert.equal(manifest.version, 2);
    assert.equal(manifest.chunks, 3);
    prefs.set(KEY, "");
    assert.deepEqual(readJSONPreference(KEY, EMPTY), LARGE);
  });

  it("prefers the committed manifest when old single-key cleanup fails", (t) => {
    const { prefs, hooks } = mockPreferences(t);
    writeJSONPreference(KEY, SMALL);
    hooks.beforeClear = (key) => {
      if (key === KEY) throw new Error("legacy key locked");
    };
    writeJSONPreference(KEY, LARGE);
    assert.equal(prefs.get(KEY), JSON.stringify(SMALL));
    assert.deepEqual(readJSONPreference(KEY, EMPTY), LARGE);
  });

  it("keeps every old chunk readable during a failed second-chunk write and a retry", (t) => {
    const { prefs, hooks } = mockPreferences(t);
    writeJSONPreference(KEY, LARGE);
    const oldManifestRaw = prefs.get(MANIFEST_KEY);
    const { generation, chunks } = readManifest(prefs);
    const oldChunks = Array.from({ length: chunks }, (_, index) => prefs.get(chunkKey(generation, index)));
    const next = { value: "b".repeat(2 * CHUNK_LENGTH) };
    hooks.beforeSet = (key) => {
      if (key === chunkKey(generation + 1, 1)) {
        assert.ok(prefs.has(chunkKey(generation + 1, 0)));
        assert.deepEqual(readJSONPreference(KEY, EMPTY), LARGE);
        throw new Error("second chunk failed");
      }
    };
    assert.throws(() => writeJSONPreference(KEY, next), /second chunk failed/);
    assert.equal(prefs.get(MANIFEST_KEY), oldManifestRaw);
    assert.deepEqual(oldChunks.map((_, index) => prefs.get(chunkKey(generation, index))), oldChunks);
    assert.equal(prefs.has(chunkKey(generation + 1, 0)), false);
    assert.deepEqual(readJSONPreference(KEY, EMPTY), LARGE);

    hooks.beforeSet = (key) => {
      if (key === MANIFEST_KEY) assert.deepEqual(readJSONPreference(KEY, EMPTY), LARGE);
    };
    writeJSONPreference(KEY, next);
    assert.equal(readManifest(prefs).generation, generation + 2);
    assert.deepEqual(readJSONPreference(KEY, EMPTY), next);
    assert.equal(prefs.has(chunkKey(generation, 0)), false);
  });

  it("rejects a valid JSON payload whose checksum or length changed", (t) => {
    const { prefs } = mockPreferences(t);
    writeJSONPreference(KEY, LARGE);
    const manifest = readManifest(prefs);
    const firstKey = chunkKey(manifest.generation, 0);
    const firstChunk = prefs.get(firstKey)!;
    prefs.set(firstKey, firstChunk.replace("aaaa", "baaa"));
    assert.deepEqual(readJSONPreference(KEY, EMPTY), EMPTY);
    prefs.set(firstKey, firstChunk);
    prefs.set(MANIFEST_KEY, JSON.stringify({ ...manifest, length: manifest.length + 1 }));
    assert.deepEqual(readJSONPreference(KEY, EMPTY), EMPTY);
    prefs.set(KEY, JSON.stringify(SMALL));
    assert.deepEqual(readJSONPreference(KEY, EMPTY), SMALL);
  });

  it("falls back to the legacy JSON when reading a chunk throws", (t) => {
    const { prefs, hooks } = mockPreferences(t);
    writeJSONPreference(KEY, LARGE);
    const { generation } = readManifest(prefs);
    prefs.set(KEY, JSON.stringify(SMALL));
    hooks.beforeGet = (key) => {
      if (key === chunkKey(generation, 0)) throw new Error("chunk read failed");
    };
    assert.deepEqual(readJSONPreference(KEY, EMPTY), SMALL);
  });

  it("reads version 1 chunks and cleans them up on a version 2 commit", (t) => {
    const { prefs } = mockPreferences(t);
    seedV1Snapshot(prefs);
    assert.deepEqual(readJSONPreference(KEY, EMPTY), LARGE);
    const next = { value: "updated".repeat(CHUNK_LENGTH) };
    writeJSONPreference(KEY, next);
    assert.equal(readManifest(prefs).version, 2);
    assert.deepEqual(readJSONPreference(KEY, EMPTY), next);
    assert.equal([...prefs.keys()].some((key) => key.startsWith(`${KEY}.chunk.`)), false);
  });

  it("switches to a single key and preserves increasing generations after downsizing", (t) => {
    const { prefs, hooks } = mockPreferences(t);
    writeJSONPreference(KEY, LARGE);
    const { generation, chunks } = readManifest(prefs);
    hooks.beforeClear = (key) => {
      if (key !== MANIFEST_KEY) return;
      assert.equal(prefs.get(KEY), JSON.stringify(SMALL));
      assert.deepEqual(readJSONPreference(KEY, EMPTY), LARGE);
    };
    writeJSONPreference(KEY, SMALL);
    assert.deepEqual(readJSONPreference(KEY, EMPTY), SMALL);
    assert.equal(prefs.has(MANIFEST_KEY), false);
    for (let index = 0; index < chunks; index++) {
      assert.equal(prefs.has(chunkKey(generation, index)), false);
    }
    writeJSONPreference(KEY, LARGE);
    assert.equal(readManifest(prefs).generation, generation + 1);
  });

  it("commits a one-chunk generation if the manifest cannot be cleared", (t) => {
    const { prefs, hooks } = mockPreferences(t);
    seedV1Snapshot(prefs);
    hooks.beforeClear = (key) => {
      if (key === MANIFEST_KEY) throw new Error("manifest locked");
    };
    writeJSONPreference(KEY, SMALL);
    const manifest = readManifest(prefs);
    assert.equal(manifest.version, 2);
    assert.equal(manifest.chunks, 1);
    assert.equal(prefs.get(chunkKey(manifest.generation, 0)), JSON.stringify(SMALL));
    assert.equal(prefs.has(`${KEY}.chunk.0`), false);
    assert.deepEqual(readJSONPreference(KEY, EMPTY), SMALL);
  });

  it("keeps the published generation if both downsizing commit paths fail", (t) => {
    const { prefs, hooks } = mockPreferences(t);
    writeJSONPreference(KEY, LARGE);
    const previous = prefs.get(MANIFEST_KEY);
    const { generation } = readManifest(prefs);
    hooks.beforeClear = (key) => {
      if (key === MANIFEST_KEY) throw new Error("manifest locked");
    };
    hooks.beforeSet = (key) => {
      if (key === MANIFEST_KEY) throw new Error("manifest write failed");
    };
    assert.throws(() => writeJSONPreference(KEY, SMALL), /manifest write failed/);
    assert.equal(prefs.get(MANIFEST_KEY), previous);
    assert.equal(prefs.has(chunkKey(generation + 1, 0)), false);
    assert.deepEqual(readJSONPreference(KEY, EMPTY), LARGE);
  });

  it("preserves a supplementary Unicode character at a chunk boundary", (t) => {
    const { prefs } = mockPreferences(t);
    const snapshot = "a".repeat(CHUNK_LENGTH - 2) + "😀tail";
    writeJSONPreference(KEY, snapshot);
    const { generation } = readManifest(prefs);
    assert.equal(prefs.get(chunkKey(generation, 1))?.startsWith("😀"), true);
    assert.equal(readJSONPreference(KEY, ""), snapshot);
  });
});
