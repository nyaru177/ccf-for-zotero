interface ChunkManifest {
  chunks: number;
  length: number;
}

interface LegacyManifest extends ChunkManifest {
  version: 1;
}

interface GenerationManifest extends ChunkManifest {
  version: 2;
  generation: number;
  checksum: string;
}

type PreferenceManifest = LegacyManifest | GenerationManifest;

// Keep each individual preference comfortably below Gecko preference limits.
const MAX_CHUNK_LENGTH = 32 * 1024;
const activeWrites = new Set<string>();

function chunkKey(
  key: string,
  manifest: PreferenceManifest,
  index: number,
): string {
  const prefix =
    manifest.version === 2 ? `${key}.gen.${manifest.generation}` : key;
  return `${prefix}.chunk.${index}`;
}

function parseValue<T>(raw: unknown): T | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseManifest(raw: unknown): PreferenceManifest | undefined {
  const manifest = parseValue<PreferenceManifest>(raw);
  if (
    !isPositiveInteger(manifest?.chunks) ||
    !isPositiveInteger(manifest.length) ||
    manifest.length > manifest.chunks * MAX_CHUNK_LENGTH ||
    manifest.chunks > manifest.length
  ) {
    return undefined;
  }

  if (manifest.version === 1) return manifest;
  if (
    manifest.version === 2 &&
    isPositiveInteger(manifest.generation) &&
    typeof manifest.checksum === "string" &&
    /^\d+:[a-f0-9]{8}$/.test(manifest.checksum)
  ) {
    return manifest;
  }
  return undefined;
}

function checksum(serialized: string): string {
  let hash = 2166136261;
  for (let index = 0; index < serialized.length; index++) {
    hash = Math.imul(hash ^ serialized.charCodeAt(index), 16777619);
  }
  return `${serialized.length}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function readChunks<T>(key: string, manifest: PreferenceManifest): T | undefined {
  const chunks: string[] = [];
  let length = 0;
  for (let index = 0; index < manifest.chunks; index++) {
    const chunk = Zotero.Prefs.get(chunkKey(key, manifest, index), true);
    if (
      typeof chunk !== "string" ||
      !chunk.length ||
      chunk.length > MAX_CHUNK_LENGTH
    ) {
      return undefined;
    }
    length += chunk.length;
    if (length > manifest.length) return undefined;
    chunks.push(chunk);
  }
  if (length !== manifest.length) return undefined;
  const serialized = chunks.join("");
  if (manifest.version === 2 && checksum(serialized) !== manifest.checksum) {
    return undefined;
  }
  return parseValue<T>(serialized);
}

export function readJSONPreference<T>(key: string, emptyValue: T): T {
  try {
    const manifest = parseManifest(Zotero.Prefs.get(`${key}.manifest`, true));
    if (manifest) {
      const value = readChunks<T>(key, manifest);
      if (value !== undefined) return value;
    }
  } catch {
    // An unreadable manifest or chunk still allows a single-key fallback.
  }
  try {
    const value = parseValue<T>(Zotero.Prefs.get(key, true));
    return value === undefined ? emptyValue : value;
  } catch {
    return emptyValue;
  }
}

function clearPreference(key: string): void {
  try {
    Zotero.Prefs.clear(key, true);
  } catch {
    // Cleanup takes place after publication and is best-effort.
  }
}

function clearChunks(key: string, manifest: PreferenceManifest): void {
  for (let index = 0; index < manifest.chunks; index++) {
    clearPreference(chunkKey(key, manifest, index));
  }
}

function writeGeneration(
  key: string,
  serialized: string,
  previous: PreferenceManifest | undefined,
): void {
  const generationKey = `${key}.generation`;
  const lastGeneration = Number(Zotero.Prefs.get(generationKey, true));
  const generation =
    1 + Math.max(
      previous?.version === 2 ? previous.generation : 0,
      isPositiveInteger(lastGeneration) ? lastGeneration : 0,
    );
  if (!Number.isSafeInteger(generation)) {
    throw new Error("Preference generation exhausted");
  }
  // Keep the counter after downsizing so a later write cannot reuse a generation.
  Zotero.Prefs.set(generationKey, String(generation), true);

  const manifest: GenerationManifest = {
    version: 2,
    generation,
    chunks: 0,
    length: serialized.length,
    checksum: checksum(serialized),
  };
  try {
    for (let offset = 0; offset < serialized.length;) {
      let end = Math.min(offset + MAX_CHUNK_LENGTH, serialized.length);
      // Keep UTF-16 surrogate pairs together across Gecko's string preferences.
      const trailing = serialized.charCodeAt(end - 1);
      if (end < serialized.length && trailing >= 0xd800 && trailing <= 0xdbff) {
        end--;
      }
      const chunk = chunkKey(key, manifest, manifest.chunks++);
      Zotero.Prefs.set(chunk, serialized.slice(offset, end), true);
      offset = end;
    }
  } catch (error) {
    clearChunks(key, manifest);
    throw error;
  }

  const manifestKey = `${key}.manifest`;
  const manifestRaw = JSON.stringify(manifest);
  try {
    Zotero.Prefs.set(manifestKey, manifestRaw, true);
  } catch (error) {
    // Confirm the staged generation is unreferenced before removing its chunks.
    let committed: boolean;
    try {
      committed = Zotero.Prefs.get(manifestKey, true) === manifestRaw;
    } catch {
      throw error;
    }
    if (!committed) {
      clearChunks(key, manifest);
      throw error;
    }
  }
  clearPreference(key);
  if (previous) clearChunks(key, previous);
}

export function writeJSONPreference<T>(key: string, value: T): void {
  // Pref writes are synchronous; guard against a pref observer reentering this key.
  if (activeWrites.has(key)) {
    throw new Error(`Preference write already in progress: ${key}`);
  }
  activeWrites.add(key);
  try {
    const serialized = JSON.stringify(value);
    const manifestKey = `${key}.manifest`;
    const previous = parseManifest(Zotero.Prefs.get(manifestKey, true));
    if (serialized.length > MAX_CHUNK_LENGTH) {
      writeGeneration(key, serialized, previous);
      return;
    }

    Zotero.Prefs.set(key, serialized, true);
    if (!previous) return;
    try {
      // Clearing the manifest is the commit point of the switch to a single key.
      Zotero.Prefs.clear(manifestKey, true);
      if (parseManifest(Zotero.Prefs.get(manifestKey, true))) {
        throw new Error("Previous preference manifest still present");
      }
    } catch {
      // Publish the small value through the manifest if the old one cannot be cleared.
      writeGeneration(key, serialized, previous);
      return;
    }
    clearChunks(key, previous);
  } finally {
    activeWrites.delete(key);
  }
}
