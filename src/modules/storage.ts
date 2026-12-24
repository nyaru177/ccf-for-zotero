import { config } from "../../package.json";
import { getCatalogVersion, getMatcherVersion } from "./matcher";
import { ItemRankState, MatchResult } from "./types";
import { getItemInputFingerprint } from "./venueResolver";
import { readJSONPreference, writeJSONPreference } from "./preferenceStore";
import { clearAutomaticStates, countCachedStates } from "./cacheStatistics";
import { notifyCacheChanged } from "./cacheEvents";

const STORE_KEY = `${config.prefsPrefix}.itemState`;
const STORE_VERSION = 1;

interface StateStore {
  version: number;
  items: Record<string, ItemRankState>;
}

let storeCache: StateStore | undefined;
const invalidatedItemIDs = new Set<string>();
const verifiedItemKeys = new Set<string>();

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
  notifyCacheChanged();
}

export function getItemKey(item: Zotero.Item): string {
  return `${item.libraryID}:${item.id}`;
}

export function clearStorageMemoryCache() {
  storeCache = undefined;
  invalidatedItemIDs.clear();
  verifiedItemKeys.clear();
}

export interface GetStoredStateOptions {
  validateInputFingerprint?: boolean;
}

export function invalidateItemStates(ids: Array<string | number>) {
  for (const id of ids) {
    const idStr = String(id);
    invalidatedItemIDs.add(idStr);
    const suffix = `:${idStr}`;
    for (const key of verifiedItemKeys) {
      if (key.endsWith(suffix)) verifiedItemKeys.delete(key);
    }
  }
}

export function getCachedRankState(item: Zotero.Item): ItemRankState | undefined {
  return loadStore().items[getItemKey(item)];
}

export function getStoredState(
  item: Zotero.Item,
  options: GetStoredStateOptions = {},
): ItemRankState | undefined {
  const itemKey = getItemKey(item);
  const state = loadStore().items[itemKey];
  const itemID = String(item.id);
  if (!state || state.source === "manual") {
    invalidatedItemIDs.delete(itemID);
    return state;
  }
  if (
    state.catalogVersion !== getCatalogVersion() ||
    state.matcherVersion !== getMatcherVersion()
  ) return undefined;

  // Verify each automatic cache entry at least once per session (surviving restarts),
  // as well as after modify notifications or explicit validation requests.
  const invalidated = invalidatedItemIDs.has(itemID);
  const needsCheck =
    invalidated ||
    options.validateInputFingerprint !== false ||
    !verifiedItemKeys.has(itemKey);
  if (needsCheck) {
    if (state.inputFingerprint) {
      if (state.inputFingerprint !== getItemInputFingerprint(item)) {
        verifiedItemKeys.delete(itemKey);
        return undefined;
      }
      invalidatedItemIDs.delete(itemID);
      verifiedItemKeys.add(itemKey);
    } else if (invalidated) {
      return undefined;
    } else {
      verifiedItemKeys.add(itemKey);
    }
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
  const savedKeys: string[] = [];
  const savedIDs: string[] = [];
  let changed = false;
  for (const { item, result, inputFingerprint } of entries) {
    const itemKey = getItemKey(item);
    if (preserveManual && store.items[itemKey]?.source === "manual") continue;
    items[itemKey] = {
      itemKey,
      status: result.status,
      source: result.source,
      rank: result.rank,
      officialRank: result.officialRank,
      parentRank: result.parentRank,
      parentAbbr: result.parentAbbr,
      parentFullName: result.parentFullName,
      parentCategory: result.parentCategory,
      trackType: result.trackType,
      conflictReason: result.conflictReason,
      candidateNames: result.candidateNames,
      evidence: result.evidence,
      secondaryCatalog: result.secondaryCatalog,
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
    savedKeys.push(itemKey);
    savedIDs.push(String(item.id));
    changed = true;
  }
  if (changed) {
    saveStore({ ...store, items });
    for (const id of savedIDs) invalidatedItemIDs.delete(id);
    for (const key of savedKeys) verifiedItemKeys.add(key);
  }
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
  if (items.length === 0) return;
  const store = loadStore();
  const nextItems = { ...store.items };
  const updatedAt = new Date().toISOString();
  for (const item of items) {
    const itemKey = getItemKey(item);
    nextItems[itemKey] = {
      itemKey,
      status: "ignored",
      source: "manual",
      updatedAt,
    };
  }
  saveStore({ ...store, items: nextItems });
  for (const item of items) {
    invalidatedItemIDs.delete(String(item.id));
    verifiedItemKeys.delete(getItemKey(item));
  }
}

export function clearItemState(item: Zotero.Item) {
  clearItemStates([item]);
}

export function clearItemStates(items: Zotero.Item[]) {
  if (items.length === 0) return;
  const store = loadStore();
  const nextItems = { ...store.items };
  let changed = false;
  for (const item of items) {
    const itemKey = getItemKey(item);
    if (itemKey in nextItems) {
      delete nextItems[itemKey];
      changed = true;
    }
  }
  if (changed) {
    saveStore({ ...store, items: nextItems });
    for (const item of items) {
      invalidatedItemIDs.delete(String(item.id));
      verifiedItemKeys.delete(getItemKey(item));
    }
  }
}

export function getCCFCacheStatistics() {
  return countCachedStates(loadStore().items);
}

export function clearAutoItemStates(): number {
  const cleared = clearAutomaticStates(loadStore(), saveStore);
  if (cleared > 0) verifiedItemKeys.clear();
  return cleared;
}
