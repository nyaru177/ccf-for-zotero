import { config } from "../../package.json";
import { getCASMatcherVersion } from "./casMatcher";
import { CASItemState, CASMatchResult } from "./casTypes";
import { getJournalInputFingerprint } from "./journalIdentity";
import { readJSONPreference, writeJSONPreference } from "./preferenceStore";
import { clearAutomaticStates, countCachedStates } from "./cacheStatistics";
import { notifyCacheChanged } from "./cacheEvents";

const CAS_STORE_KEY = `${config.prefsPrefix}.casState`;
const CAS_STORE_VERSION = 1;

interface CASStateStore {
  version: number;
  items: Record<string, CASItemState>;
}

let casStoreCache: CASStateStore | undefined;
const invalidatedItemIDs = new Set<string>();
const verifiedItemKeys = new Set<string>();

function readCASStoreFromPrefs(): CASStateStore {
  const parsed = readJSONPreference<Partial<CASStateStore>>(CAS_STORE_KEY, {});
  return {
    version: parsed.version || CAS_STORE_VERSION,
    items: parsed.items || {},
  };
}

function loadCASStore(): CASStateStore {
  if (!casStoreCache) {
    casStoreCache = readCASStoreFromPrefs();
  }
  return casStoreCache;
}

function saveCASStore(store: CASStateStore) {
  writeJSONPreference(CAS_STORE_KEY, store);
  casStoreCache = store;
  notifyCacheChanged();
}

export function getCASItemKey(item: Zotero.Item): string {
  return `${item.libraryID}:${item.id}`;
}

export function clearCASStorageMemoryCache() {
  casStoreCache = undefined;
  invalidatedItemIDs.clear();
  verifiedItemKeys.clear();
}

export interface GetStoredCASStateOptions {
  validateInputFingerprint?: boolean;
}

export function invalidateCASItemStates(ids: Array<string | number>) {
  for (const id of ids) {
    const idStr = String(id);
    invalidatedItemIDs.add(idStr);
    const suffix = `:${idStr}`;
    for (const key of verifiedItemKeys) {
      if (key.endsWith(suffix)) verifiedItemKeys.delete(key);
    }
  }
}

export function getCachedCASState(item: Zotero.Item): CASItemState | undefined {
  return loadCASStore().items[getCASItemKey(item)];
}

export function getStoredCASState(
  item: Zotero.Item,
  catalogVersion: string,
  options: GetStoredCASStateOptions = {},
): CASItemState | undefined {
  const itemKey = getCASItemKey(item);
  const state = loadCASStore().items[itemKey];
  const itemID = String(item.id);
  if (!state || state.source === "manual") {
    invalidatedItemIDs.delete(itemID);
    return state;
  }
  if (
    state.catalogVersion !== catalogVersion ||
    state.matcherVersion !== getCASMatcherVersion()
  ) return undefined;

  const invalidated = invalidatedItemIDs.has(itemID);
  const needsCheck =
    invalidated ||
    options.validateInputFingerprint !== false ||
    !verifiedItemKeys.has(itemKey);
  if (needsCheck) {
    if (state.inputFingerprint) {
      if (state.inputFingerprint !== getJournalInputFingerprint(item)) {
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

export function saveCASMatchResults(
  entries: Array<{ item: Zotero.Item; result: CASMatchResult; inputFingerprint?: string }>,
  catalogVersion: string,
  preserveManual = false,
) {
  if (entries.length === 0) return;

  const store = loadCASStore();
  const items = { ...store.items };
  const updatedAt = new Date().toISOString();
  const matcherVersion = getCASMatcherVersion();
  const savedKeys: string[] = [];
  const savedIDs: string[] = [];

  let changed = false;
  for (const { item, result, inputFingerprint } of entries) {
    const itemKey = getCASItemKey(item);
    if (preserveManual && store.items[itemKey]?.source === "manual") continue;
    items[itemKey] = {
      ...result,
      itemKey,
      catalogVersion,
      matcherVersion,
      inputFingerprint: inputFingerprint ?? getJournalInputFingerprint(item),
      updatedAt,
    };
    savedKeys.push(itemKey);
    savedIDs.push(String(item.id));
    changed = true;
  }

  if (changed) {
    saveCASStore({ ...store, items });
    for (const id of savedIDs) invalidatedItemIDs.delete(id);
    for (const key of savedKeys) verifiedItemKeys.add(key);
  }
}

export function saveCASMatchResult(
  item: Zotero.Item,
  result: CASMatchResult,
  catalogVersion: string,
) {
  saveCASMatchResults([{ item, result }], catalogVersion);
}

export function saveManualCASMatches(
  items: Zotero.Item[],
  result: CASMatchResult,
  catalogVersion: string,
) {
  saveCASMatchResults(
    items.map((item) => ({
      item,
      result: { ...result, source: "manual" },
    })),
    catalogVersion,
  );
}

export function ignoreCASItems(items: Zotero.Item[]) {
  if (items.length === 0) return;
  const store = loadCASStore();
  const nextItems = { ...store.items };
  const updatedAt = new Date().toISOString();
  for (const item of items) {
    const itemKey = getCASItemKey(item);
    nextItems[itemKey] = {
      itemKey,
      status: "ignored",
      source: "manual",
      updatedAt,
    };
  }
  saveCASStore({ ...store, items: nextItems });
  for (const item of items) {
    invalidatedItemIDs.delete(String(item.id));
    verifiedItemKeys.delete(getCASItemKey(item));
  }
}

export function clearCASItemStates(items: Zotero.Item[]) {
  if (items.length === 0) return;
  const store = loadCASStore();
  const nextItems = { ...store.items };
  let changed = false;
  for (const item of items) {
    const itemKey = getCASItemKey(item);
    if (itemKey in nextItems) {
      delete nextItems[itemKey];
      changed = true;
    }
  }
  if (changed) {
    saveCASStore({ ...store, items: nextItems });
    for (const item of items) {
      invalidatedItemIDs.delete(String(item.id));
      verifiedItemKeys.delete(getCASItemKey(item));
    }
  }
}

export function getCASCacheStatistics() {
  return countCachedStates(loadCASStore().items);
}

export function clearAutoCASStates(): number {
  const cleared = clearAutomaticStates(loadCASStore(), saveCASStore);
  if (cleared > 0) verifiedItemKeys.clear();
  return cleared;
}
