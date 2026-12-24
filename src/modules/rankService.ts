import { getCatalogVersion, getMatcherVersion, matchCandidates } from "./matcher";
import { getItemInputFingerprint, resolveVenueCandidates } from "./venueResolver";
import {
  getItemKey,
  getStoredState,
  saveMatchResult,
  saveMatchResults,
} from "./storage";
import { ItemRankState, MatchResult } from "./types";

export interface GetDisplayStateOptions {
  computeIfMissing?: boolean;
  validateInputFingerprint?: boolean;
}

export interface RefreshItemsRankOptions {
  onProgress?: (
    done: number,
    total: number,
    item: Zotero.Item,
    result: MatchResult,
  ) => void | Promise<void>;
  shouldCancel?: () => boolean;
  saveBatchSize?: number;
  preserveManual?: boolean;
}

export interface RefreshItemsRankResult {
  entries: Array<{ item: Zotero.Item; result: MatchResult }>;
  processed: number;
  total: number;
  cancelled: boolean;
}

export interface FilterItemsByDisplayStatusOptions {
  onProgress?: (
    done: number,
    total: number,
    item: Zotero.Item,
    state: ItemRankState,
  ) => void | Promise<void>;
  shouldCancel?: () => boolean;
}

export interface FilterItemsByDisplayStatusResult {
  items: Zotero.Item[];
  processed: number;
  total: number;
  cancelled: boolean;
}

export function resolveItemRank(item: Zotero.Item): MatchResult {
  const resolution = resolveVenueCandidates(item);
  return matchCandidates(resolution.candidates, resolution.isPreprint, resolution);
}

export function getDisplayState(
  item: Zotero.Item,
  options: GetDisplayStateOptions = {},
): ItemRankState {
  const stored = getStoredState(item, {
    validateInputFingerprint: options.validateInputFingerprint,
  });
  if (stored) {
    return stored;
  }

  if (options.computeIfMissing === false) {
    return toItemRankState(item, {
      status: "unknown",
      source: "auto",
      confidence: 0,
      matchMethod: "无有效缓存；未在列排序路径即时计算",
    });
  }

  const result = resolveItemRank(item);
  return toItemRankState(item, result);
}

/**
 * The Zotero custom-column hot path must never run the matcher or read every
 * venue field. Background refreshes populate this cache separately.
 */
export function getColumnDisplayState(item: Zotero.Item): ItemRankState {
  return getDisplayState(item, {
    computeIfMissing: false,
    validateInputFingerprint: false,
  });
}

export function hasCachedRankState(item: Zotero.Item): boolean {
  return Boolean(
    getStoredState(item, { validateInputFingerprint: false }),
  );
}

function toItemRankState(item: Zotero.Item, result: MatchResult): ItemRankState {
  return {
    itemKey: getItemKey(item),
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
    matchedField: result.matchedField,
    matchedValue: result.matchedValue,
    matchMethod: result.matchMethod,
    catalogVersion: getCatalogVersion(),
    matcherVersion: getMatcherVersion(),
    updatedAt: new Date().toISOString(),
  };
}

export function refreshItemRank(item: Zotero.Item) {
  const result = resolveItemRank(item);
  saveMatchResult(item, result);
  return result;
}

export async function filterItemsByDisplayStatus(
  items: Zotero.Item[],
  statuses: Array<ItemRankState["status"]>,
  options: FilterItemsByDisplayStatusOptions = {},
): Promise<FilterItemsByDisplayStatusResult> {
  const statusSet = new Set(statuses);
  const matchedItems: Zotero.Item[] = [];
  const total = items.length;
  let processed = 0;

  for (let index = 0; index < items.length; index++) {
    if (options.shouldCancel?.()) break;

    const item = items[index];
    const state = getDisplayState(item, {
      computeIfMissing: false,
      validateInputFingerprint: true,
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

export async function refreshItemsRank(
  items: Zotero.Item[],
  options: RefreshItemsRankOptions = {},
): Promise<RefreshItemsRankResult> {
  const entries: Array<{ item: Zotero.Item; result: MatchResult }> = [];
  let pendingSave: Parameters<typeof saveMatchResults>[0] = [];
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
      getStoredState(item, { validateInputFingerprint: false })?.source === "manual"
    ) continue;

    const result = resolveItemRank(item);
    const entry = { item, result };
    entries.push(entry);
    pendingSave.push({ ...entry, inputFingerprint: getItemInputFingerprint(item) });

    if (pendingSave.length >= saveBatchSize) {
      saveMatchResults(pendingSave, preserveManual);
      pendingSave = [];
    }

    await options.onProgress?.(processed, total, item, result);
  }

  saveMatchResults(pendingSave, preserveManual);

  return {
    entries,
    processed,
    total,
    cancelled: processed < total || Boolean(options.shouldCancel?.()),
  };
}
