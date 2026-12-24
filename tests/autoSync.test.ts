import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import hooks from "../src/hooks";
import "../src/modules/casCatalogData";
import { getCASCatalogVersion } from "../src/modules/casCatalog";
import {
  clearCASStorageMemoryCache,
  getStoredCASState,
  ignoreCASItems,
  saveManualCASMatches,
} from "../src/modules/casStorage";
import { tryStartClassification } from "../src/modules/classificationTask";
import { startBackgroundWarmup } from "../src/modules/backgroundWarmup";
import {
  clearAutoCaches,
  getCacheStatistics,
  getCatalogInfo,
  getPluginSettings,
  setAutoClassifyNewItems,
  setStartupWarmupEnabled,
  updatePluginSettings,
} from "../src/modules/pluginPrefs";
import {
  clearStorageMemoryCache,
  getStoredState,
  ignoreItems,
  saveManualMatch,
} from "../src/modules/storage";

function makeItem(id: number, itemType = "journalArticle", parentID?: number) {
  const fields: Record<string, string> = {};
  const item = {
    id,
    libraryID: 1,
    itemType,
    parentID,
    isRegularItem: () => !["attachment", "note", "annotation"].includes(itemType),
    getField: (name: string) => fields[name] || "",
  } as unknown as Zotero.Item;
  return { fields, item };
}

async function setup(t: TestContext, items: Zotero.Item[], useAsync = true) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const prefs = new Map<string, string | boolean>();
  const write = t.mock.fn((key: string, value: string | boolean) => prefs.set(key, value));
  const resolveItems = t.mock.fn((ids: number[]) => items.filter((item) => ids.includes(item.id)));
  const cache = t.mock.fn((_ids: number[] | true) => {});
  const repaint = t.mock.fn();
  const trigger = t.mock.fn();
  const unregister = t.mock.fn();
  const log = t.mock.fn();
  let observer: { notify: _ZoteroTypes.Notifier.Notify } | undefined;
  const register = t.mock.fn((value: typeof observer, _types: string[], _id: string) => {
    observer = value;
    return "test-observer";
  });
  const globals = globalThis as any;
  const saved = { Zotero: globals.Zotero, addon: globals.addon, ztoolkit: globals.ztoolkit };
  globals.addon = { data: { alive: true, config: { addonInstance: "CCFForZotero" } } };
  globals.ztoolkit = { log, unregisterAll() {} };
  const itemsAPI = {
    getAsync: useAsync ? async (ids: number[]) => resolveItems(ids) : undefined,
    get: useAsync ? undefined : resolveItems,
  };
  globals.Zotero = {
    getMainWindows: () => [],
    getActiveZoteroPane: () => ({
      itemsView: {
        getRowIndexByID: (id: number) => Number(id) - 1,
        invalidateRowCache: cache,
        tree: { invalidateRow: repaint, invalidate: repaint },
      },
    }),
    Items: itemsAPI,
    ItemTreeManager: { registerColumns() {} },
    PreferencePanes: { register() {}, unregister() {} },
    Prefs: {
      get: (key: string) => prefs.get(key),
      set: write,
      clear: (key: string) => prefs.delete(key),
    },
    Notifier: { registerObserver: register, unregisterObserver: unregister, trigger },
  };
  clearStorageMemoryCache();
  clearCASStorageMemoryCache();
  t.after(async () => {
    if (globals.addon.data.alive) await hooks.onShutdown();
    clearStorageMemoryCache();
    clearCASStorageMemoryCache();
    Object.assign(globals, saved);
  });
  await hooks.onStartup();
  assert.deepEqual(register.mock.calls[0]?.arguments.slice(1), [["item"], "ccf-for-zotero"]);
  return {
    notify: (event: _ZoteroTypes.Notifier.Event, ids: number[] | string[]) =>
      observer?.notify(event, "item", ids, {}),
    async tick(ms = 600) {
      t.mock.timers.tick(ms);
      await setImmediate();
    },
    cache, itemsAPI, repaint, resolveItems, trigger, unregister, write,
  };
}

it("debounces add and modify, writes both caches, and reuses unchanged fingerprints", async (t) => {
  const { item, fields } = makeItem(1);
  const items = [
    item,
    makeItem(2, "attachment").item,
    makeItem(3, "note").item,
    makeItem(4, "annotation").item,
    makeItem(5, "journalArticle", 1).item,
  ];
  const env = await setup(t, items);
  const version = getCASCatalogVersion();

  env.notify("add", [1, 2, 3, 4, 5]);
  await env.tick(400);
  fields.publicationTitle = "Information Processing & Management";
  fields.ISSN = "0306-4573";
  env.notify("modify", ["1"]);
  await env.tick(599);
  assert.equal(env.resolveItems.mock.callCount(), 0);
  await env.tick(1);

  assert.deepEqual(env.resolveItems.mock.calls.map((call) => call.arguments[0]), [[1, 2, 3, 4, 5]]);
  assert.equal(getStoredState(item)?.abbr, "IPM");
  assert.equal(getStoredCASState(item, version)?.status, "matched");
  assert.deepEqual(getCacheStatistics(), {
    ccf: { total: 1, manual: 0, auto: 1 },
    cas: { total: 1, manual: 0, auto: 1 },
  });
  assert.deepEqual(env.cache.mock.calls.map((call) => call.arguments[0]), [[1]]);
  const writes = env.write.mock.callCount();

  env.notify("modify", [1]);
  assert.equal(getStoredState(item, { validateInputFingerprint: false })?.abbr, "IPM");
  await env.tick();
  assert.equal(env.write.mock.callCount(), writes);
  assert.equal(env.repaint.mock.callCount(), 1);

  fields.publicationTitle = "Scientific Reports";
  fields.ISSN = "2045-2322";
  env.notify("modify", [1]);
  await env.tick();
  assert.notEqual(getStoredState(item)?.abbr, "IPM");
  assert.equal(getStoredCASState(item, version)?.journalTitle, "Scientific Reports");
  assert.equal(env.write.mock.callCount(), writes + 2);
  assert.equal(env.repaint.mock.callCount(), 2);
  assert.equal(env.trigger.mock.callCount(), 0);
});

it("waits for an occupied task, preserves manual and ignored states, and unregisters on shutdown", async (t) => {
  const manual = makeItem(1).item;
  const ignored = makeItem(2).item;
  const automatic = makeItem(3).item;
  const env = await setup(t, [manual, ignored, automatic], false);
  const version = getCASCatalogVersion();
  saveManualMatch(manual, { status: "matched", source: "manual", abbr: "ACL" });
  saveManualCASMatches([manual], { status: "matched", source: "manual" }, version);
  ignoreItems([ignored]);
  ignoreCASItems([ignored]);
  const writes = env.write.mock.callCount();

  const release = tryStartClassification();
  assert.ok(release);
  try {
    env.notify("modify", [1, 2, 3]);
    await env.tick();
    assert.equal(env.resolveItems.mock.callCount(), 0);
  } finally {
    release();
  }
  await env.tick();
  assert.equal(env.write.mock.callCount(), writes + 2);
  assert.equal(getStoredState(manual)?.abbr, "ACL");
  assert.equal(getStoredCASState(manual, version)?.source, "manual");
  assert.equal(getStoredState(ignored)?.status, "ignored");
  assert.equal(getStoredCASState(ignored, version)?.status, "ignored");
  assert.deepEqual(env.cache.mock.calls[0]?.arguments, [[3]]);

  env.notify("add", [4]);
  await hooks.onShutdown();
  await env.tick();
  assert.deepEqual(env.unregister.mock.calls.map((call) => call.arguments), [["test-observer"]]);
  assert.equal(env.resolveItems.mock.callCount(), 1);
});

it("persists preferences and clears only automatic cache entries", async (t) => {
  const manual = makeItem(1).item;
  const ignored = makeItem(2).item;
  const automatic = makeItem(3).item;
  const env = await setup(t, [manual, ignored, automatic]);
  const version = getCASCatalogVersion();
  assert.deepEqual(getPluginSettings(), {
    autoClassifyNewItems: true,
    startupWarmupEnabled: true,
    nonMainDisplayMode: "enhanced",
    customTrackPolicies: {
      findings: "downgrade-1",
      workshop: "downgrade-1",
      short: "downgrade-1",
      demo: "tag-only",
    },
    distinguishNonMainInList: true,
    showParentVenueInTooltip: true,
    includeNonMainInSort: true,
  });
  assert.deepEqual(updatePluginSettings({ autoClassifyNewItems: false }), {
    autoClassifyNewItems: false,
    startupWarmupEnabled: true,
    nonMainDisplayMode: "enhanced",
    customTrackPolicies: {
      findings: "downgrade-1",
      workshop: "downgrade-1",
      short: "downgrade-1",
      demo: "tag-only",
    },
    distinguishNonMainInList: true,
    showParentVenueInTooltip: true,
    includeNonMainInSort: true,
  });
  setStartupWarmupEnabled(false);
  const win = { setTimeout: t.mock.fn() };
  startBackgroundWarmup(win as unknown as Window);
  assert.equal(win.setTimeout.mock.callCount(), 0);

  env.notify("add", [3]);
  await env.tick();
  assert.equal(env.resolveItems.mock.callCount(), 0);
  setAutoClassifyNewItems(true);
  assert.deepEqual(getPluginSettings(), {
    autoClassifyNewItems: true,
    startupWarmupEnabled: false,
    nonMainDisplayMode: "enhanced",
    customTrackPolicies: {
      findings: "downgrade-1",
      workshop: "downgrade-1",
      short: "downgrade-1",
      demo: "tag-only",
    },
    distinguishNonMainInList: true,
    showParentVenueInTooltip: true,
    includeNonMainInSort: true,
  });

  saveManualMatch(manual, { status: "matched", source: "manual", abbr: "ACL" });
  saveManualCASMatches([manual], { status: "matched", source: "manual" }, version);
  ignoreItems([ignored]);
  ignoreCASItems([ignored]);
  env.notify("add", [3]);
  await env.tick();
  const before = { total: 3, auto: 1, manual: 2 };
  assert.deepEqual(getCacheStatistics(), { ccf: before, cas: before });
  assert.equal(getCatalogInfo().cas.version, version);
  assert.ok(getCatalogInfo().ccf.venueCount > 0);

  assert.deepEqual(clearAutoCaches(), { ccfCleared: 1, casCleared: 1 });
  assert.deepEqual(env.cache.mock.calls.at(-1)?.arguments, [true]);
  clearStorageMemoryCache();
  clearCASStorageMemoryCache();
  const after = { total: 2, auto: 0, manual: 2 };
  assert.deepEqual(getCacheStatistics(), { ccf: after, cas: after });
  assert.equal(getStoredState(automatic), undefined);
  assert.equal(getStoredCASState(automatic, version), undefined);
  assert.equal(getStoredState(manual)?.abbr, "ACL");
  assert.equal(getStoredCASState(manual, version)?.source, "manual");
  assert.equal(getStoredState(ignored)?.status, "ignored");
  assert.equal(getStoredCASState(ignored, version)?.status, "ignored");
});

it("discards items from a lookup that completes after shutdown", async (t) => {
  const { item } = makeItem(1);
  const env = await setup(t, [item]);
  const lookup = Promise.withResolvers<Zotero.Item[]>();
  env.itemsAPI.getAsync = t.mock.fn(() => lookup.promise);

  env.notify("add", [1]);
  await env.tick();
  assert.equal(env.write.mock.callCount(), 0);
  await hooks.onShutdown();
  lookup.resolve([item]);
  await setImmediate();
  assert.equal(env.write.mock.callCount(), 0);
  assert.equal(env.repaint.mock.callCount(), 0);
});
