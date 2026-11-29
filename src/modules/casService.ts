import {
  getCASCatalogStatusText,
  getCASCatalogVersion,
  getCASIndex,
  hasBundledCASSnapshot,
  ensureCASCatalog,
} from "./casCatalog";
import { getCASMatcherVersion, matchCASCandidates } from "./casMatcher";
import { CASItemState, CASMatchResult } from "./casTypes";
import {
  getCASItemKey,
  getStoredCASState,
  saveCASMatchResult,
  saveCASMatchResults,
} from "./casStorage";
import {
  getJournalInputFingerprint,
  isCASApplicableItem,
  resolveJournalIdentityCandidates,
} from "./journalIdentity";

export interface GetCASDisplayStateOptions {
  computeIfMissing?: boolean;
  validateInputFingerprint?: boolean;
  includeInputFingerprint?: boolean;
}

export interface RefreshCASItemsOptions {
  onProgress?: (
    done: number,
    total: number,
    item: Zotero.Item,
    result: CASMatchResult,
  ) => void | Promise<void>;
  shouldCancel?: () => boolean;
  saveBatchSize?: number;
  preserveManual?: boolean;
}

export interface RefreshCASItemsResult {
  entries: Array<{ item: Zotero.Item; result: CASMatchResult }>;
  processed: number;
  total: number;
  cancelled: boolean;
}

export interface FilterCASItemsByDisplayStatusOptions {
  onProgress?: (
    done: number,
    total: number,
    item: Zotero.Item,
    state: CASItemState,
  ) => void | Promise<void>;
  shouldCancel?: () => boolean;
}

export interface FilterCASItemsByDisplayStatusResult {
  items: Zotero.Item[];
  processed: number;
  total: number;
  cancelled: boolean;
}

function makeNotApplicableResult(): CASMatchResult {
  return {
    status: "not-applicable",
    source: "auto",
    matchMethod: "条目类型不适用 CAS 期刊分区",
    confidence: 1,
    catalogVersion: getCASCatalogVersion(),
  };
}

function makeDataMissingResult(): CASMatchResult {
  return {
    status: "data-missing",
    source: "auto",
    matchMethod: getCASCatalogStatusText(),
    confidence: 0,
    catalogVersion: getCASCatalogVersion(),
  };
}

function makeUnknownWithoutComputeResult(): CASMatchResult {
  return {
    status: "unknown",
    source: "auto",
    matchMethod: "无有效缓存；未在列排序路径即时计算",
    confidence: 0,
    catalogVersion: getCASCatalogVersion(),
  };
}

export function resolveCASItem(item: Zotero.Item): CASMatchResult {
  if (!isCASApplicableItem(item)) {
    return makeNotApplicableResult();
  }

  return resolveApplicableCASItem(item);
}

function resolveApplicableCASItem(item: Zotero.Item): CASMatchResult {
  if (!hasBundledCASSnapshot()) {
    return makeDataMissingResult();
  }

  return matchCASCandidates(resolveJournalIdentityCandidates(item), getCASIndex());
}

function toCASItemState(
  item: Zotero.Item,
  result: CASMatchResult,
  options: { includeInputFingerprint?: boolean } = {},
): CASItemState {
  const state: CASItemState = {
    ...result,
    itemKey: getCASItemKey(item),
    catalogVersion: getCASCatalogVersion(),
    matcherVersion: getCASMatcherVersion(),
    updatedAt: new Date().toISOString(),
  };
  if (options.includeInputFingerprint !== false) {
    state.inputFingerprint = getJournalInputFingerprint(item);
  }
  return state;
}

export function getCASDisplayState(
  item: Zotero.Item,
  options: GetCASDisplayStateOptions = {},
): CASItemState {
  if (!isCASApplicableItem(item)) {
    return toCASItemState(item, makeNotApplicableResult(), options);
  }

  const stored = getStoredCASState(item, getCASCatalogVersion(), {
    validateInputFingerprint: options.validateInputFingerprint,
  });
  if (stored) {
    return stored;
  }

  if (!hasBundledCASSnapshot()) {
    return toCASItemState(item, makeDataMissingResult(), options);
  }

  if (options.computeIfMissing === false) {
    return toCASItemState(item, makeUnknownWithoutComputeResult(), options);
  }

  return toCASItemState(item, resolveApplicableCASItem(item), options);
}

/**
 * Check CAS applicability and use the cache without loading the catalog or
 * running the full journal matcher on the column path.
 */
export function getCASColumnDisplayState(item: Zotero.Item): CASItemState {
  return getCASDisplayState(item, {
    computeIfMissing: false,
    validateInputFingerprint: false,
    includeInputFingerprint: false,
  });
}

export function hasCachedCASState(item: Zotero.Item): boolean {
  return Boolean(
    getStoredCASState(item, getCASCatalogVersion(), {
      validateInputFingerprint: false,
    }),
  );
}

export function refreshCASItem(item: Zotero.Item) {
  const result = resolveCASItem(item);
  saveCASMatchResult(item, result, getCASCatalogVersion());
  return result;
}

export async function filterCASItemsByDisplayStatus(
  items: Zotero.Item[],
  statuses: Array<CASItemState["status"]>,
  options: FilterCASItemsByDisplayStatusOptions = {},
): Promise<FilterCASItemsByDisplayStatusResult> {
  await ensureCASCatalog();
  const statusSet = new Set(statuses);
  const matchedItems: Zotero.Item[] = [];
  const total = items.length;
  let processed = 0;

  for (let index = 0; index < items.length; index++) {
    if (options.shouldCancel?.()) break;

    const item = items[index];
    const state = getCASDisplayState(item, {
      computeIfMissing: false,
      validateInputFingerprint: true,
      includeInputFingerprint: false,
    });
    processed = index + 1;
    if (statusSet.has(state.status)) {
      matchedItems.push(item);
    }

    await options.onProgress?.(processed, total, item, state);
  }

  return {
    items: matchedItems,
    processed,
    total,
    cancelled: processed < total || Boolean(options.shouldCancel?.()),
  };
}

export async function refreshCASItems(
  items: Zotero.Item[],
  options: RefreshCASItemsOptions = {},
): Promise<RefreshCASItemsResult> {
  await ensureCASCatalog();
  const entries: Array<{ item: Zotero.Item; result: CASMatchResult }> = [];
  let pendingSave: Parameters<typeof saveCASMatchResults>[0] = [];
  const catalogVersion = getCASCatalogVersion();
  const total = items.length;
  const saveBatchSize = Math.max(options.saveBatchSize || total || 1, 1);
  const preserveManual = options.preserveManual !== false;
  let processed = 0;

  for (let index = 0; index < items.length; index++) {
    if (options.shouldCancel?.()) break;

    const item = items[index];
    processed = index + 1;
    if (
      preserveManual &&
      getStoredCASState(item, catalogVersion, { validateInputFingerprint: false })
        ?.source === "manual"
    ) continue;

    const result = resolveCASItem(item);
    const entry = { item, result };
    entries.push(entry);
    pendingSave.push({ ...entry, inputFingerprint: getJournalInputFingerprint(item) });

    if (pendingSave.length >= saveBatchSize) {
      saveCASMatchResults(pendingSave, catalogVersion, preserveManual);
      pendingSave = [];
    }

    await options.onProgress?.(processed, total, item, result);
  }

  saveCASMatchResults(pendingSave, catalogVersion, preserveManual);

  return {
    entries,
    processed,
    total,
    cancelled: processed < total || Boolean(options.shouldCancel?.()),
  };
}
