import { config } from "../../package.json";
import { getCatalogVersion, getMatcherVersion } from "./matcher";
import { ItemRankState, MatchResult } from "./types";
import { getItemInputFingerprint } from "./venueResolver";
import { readJSONPreference, writeJSONPreference } from "./preferenceStore";
import { clearAutomaticStates, countCachedStates } from "./cacheStatistics";

const STORE_KEY = `${config.prefsPrefix}.itemState`;
const STORE_VERSION = 1;

interface StateStore {
  version: number;
  items: Record<string, ItemRankState>;
}

let storeCache: StateStore | undefined;
const invalidatedItemIDs = new Set<string>();

function emptyStore(): StateStore {
  return { version: STORE_VERSION, items: {} };
}

function readStoreFromPrefs(): StateStore {
  const parsed = readJSONPreference<Partial<StateStore>>(STORE_KEY, {});
  return {
    version: parsed.version || STORE_VERSION,
    items: parsed.items || {},
  };
}

function loadStore(): StateStore {
  if (!storeCache) {
    storeCache = readStoreFromPrefs();
  }
  return storeCache;
}

function saveStore(store: StateStore) {
  writeJSONPreference(STORE_KEY, store);
  storeCache = store;
}

export function getItemKey(item: Zotero.Item): string {
  return `${item.libraryID}:${item.id}`;
}

export function clearStorageMemoryCache() {
  storeCache = undefined;
  invalidatedItemIDs.clear();
}

export interface GetStoredStateOptions {
  validateInputFingerprint?: boolean;
}

export function invalidateItemStates(ids: Array<string | number>) {
  for (const id of ids) {
    invalidatedItemIDs.add(String(id));
  }
}

export function getCachedRankState(item: Zotero.Item): ItemRankState | undefined {
  return loadStore().items[getItemKey(item)];
}

export function getStoredState(
  item: Zotero.Item,
  options: GetStoredStateOptions = {},
): ItemRankState | undefined {
  const state = getCachedRankState(item);
  const itemID = String(item.id);
  if (!state || state.source === "manual") {
    invalidatedItemIDs.delete(itemID);
    return state;
  }
  if (
    state.catalogVersion !== getCatalogVersion() ||
    state.matcherVersion !== getMatcherVersion()
  ) return undefined;

  // A modify notification requests a fingerprint check even on the column path.
  const invalidated = invalidatedItemIDs.has(itemID);
  if (invalidated || options.validateInputFingerprint !== false) {
    if (state.inputFingerprint) {
      if (state.inputFingerprint !== getItemInputFingerprint(item)) return undefined;
    } else if (invalidated) {
      return undefined;
    }
    invalidatedItemIDs.delete(itemID);
  }
  return state;
}

export function saveMatchResult(item: Zotero.Item, result: MatchResult) {
  saveMatchResults([{ item, result }]);
}

export function saveMatchResults(
  entries: Array<{ item: Zotero.Item; result: MatchResult; inputFingerprint?: string }>,
  preserveManual = false,
) {
  if (entries.length === 0) return;

  const store = loadStore();
  const items = { ...store.items };
  const updatedAt = new Date().toISOString();
  const catalogVersion = getCatalogVersion();
  const matcherVersion = getMatcherVersion();
  let changed = false;
  for (const { item, result, inputFingerprint } of entries) {
    const itemKey = getItemKey(item);
    if (preserveManual && store.items[itemKey]?.source === "manual") continue;
    items[itemKey] = {
      itemKey,
      status: result.status,
      source: result.source,
      rank: result.rank,
      abbr: result.abbr,
      fullName: result.fullName,
      category: result.category,
      venueText: result.venueText,
      confidence: result.confidence,
      inputFingerprint: inputFingerprint ?? getItemInputFingerprint(item),
      matchedField: result.matchedField,
      matchedValue: result.matchedValue,
      matchMethod: result.matchMethod,
      catalogVersion,
      matcherVersion,
      updatedAt,
    };
    changed = true;
  }
  if (changed) saveStore({ ...store, items });
}

export function saveManualMatch(item: Zotero.Item, result: MatchResult) {
  saveManualMatches([item], result);
}

export function saveManualMatches(items: Zotero.Item[], result: MatchResult) {
  saveMatchResults(
    items.map((item) => ({
      item,
      result: { ...result, source: "manual" },
    })),
  );
}

export function ignoreItem(item: Zotero.Item) {
  ignoreItems([item]);
}

export function ignoreItems(items: Zotero.Item[]) {
  const store = loadStore();
  const updatedAt = new Date().toISOString();
  for (const item of items) {
    const itemKey = getItemKey(item);
    store.items[itemKey] = {
      itemKey,
      status: "ignored",
      source: "manual",
      updatedAt,
    };
  }
  saveStore(store);
}

export function clearItemState(item: Zotero.Item) {
  clearItemStates([item]);
}

export function clearItemStates(items: Zotero.Item[]) {
  const store = loadStore();
  for (const item of items) {
    delete store.items[getItemKey(item)];
  }
  saveStore(store);
}

export function getCCFCacheStatistics() {
  return countCachedStates(loadStore().items);
}

export function clearAutoItemStates(): number {
  return clearAutomaticStates(loadStore(), saveStore);
}
