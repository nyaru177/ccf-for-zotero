import { isBackgroundWarmupRunning } from "./backgroundWarmup";
import {
  ensureCASCatalog,
  getCASCatalogVersion,
  hasBundledCASSnapshot,
} from "./casCatalog";
import { refreshCASItems } from "./casService";
import { getStoredCASState } from "./casStorage";
import {
  isClassificationRunning,
  tryStartClassification,
} from "./classificationTask";
import { isRegularTopLevelItem } from "./initialization";
import { getAutoClassifyNewItems } from "./pluginPrefs";
import { refreshItemsRank } from "./rankService";
import { getStoredState } from "./storage";
import { softRefreshItemsView } from "./viewRefresh";

const DEBOUNCE_INTERVAL = 600;
const YIELD_BUDGET_MS = 25;
const AUTO_SAVE_BATCH_SIZE = 250;
const pendingIDs = new Set<number>();
let generation = 0;
let enabled = false;
let processing = false;
let cancelTimer: (() => void) | undefined;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function yieldControl(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof setTimeout === "function") {
      setTimeout(resolve, 0);
    } else {
      const win = Zotero.getMainWindow?.();
      if (win?.setTimeout) win.setTimeout(resolve, 0);
      else resolve();
    }
  });
}

function isCurrent(runGeneration: number): boolean {
  return enabled && generation === runGeneration && !Zotero.closing;
}

function schedule() {
  cancelTimer?.();
  const scheduledGeneration = generation;
  const run = () => {
    cancelTimer = undefined;
    if (isCurrent(scheduledGeneration)) void processQueue(scheduledGeneration);
  };

  // Bootstrap scripts may run without a DOM timer on the plug-in global.
  if (typeof setTimeout === "function") {
    const timer = setTimeout(run, DEBOUNCE_INTERVAL);
    cancelTimer = () => clearTimeout(timer);
  } else {
    const win = Zotero.getMainWindow();
    if (!win) return;
    const timer = win.setTimeout(run, DEBOUNCE_INTERVAL);
    cancelTimer = () => win.clearTimeout(timer);
  }
}

async function getQueuedItems(ids: number[]): Promise<Zotero.Item[]> {
  const items =
    typeof Zotero.Items.getAsync === "function"
      ? await Zotero.Items.getAsync(ids)
      : Zotero.Items.get(ids);
  return items.filter(isRegularTopLevelItem);
}

async function classifyItems(items: Zotero.Item[], runGeneration: number) {
  const updated = new Set<Zotero.Item>();
  const shouldCancel = () => !isCurrent(runGeneration);
  let lastYieldAt = nowMs();
  const onProgress = async (done: number, total: number) => {
    if (done < total && !shouldCancel() && nowMs() - lastYieldAt >= YIELD_BUDGET_MS) {
      await yieldControl();
      lastYieldAt = nowMs();
    }
  };
  const options = {
    saveBatchSize: AUTO_SAVE_BATCH_SIZE,
    preserveManual: true,
    shouldCancel,
    onProgress,
  };
  const fingerprintOptions = { validateInputFingerprint: true };

  try {
    const ccfItems = items.filter((item) => !getStoredState(item, fingerprintOptions));
    if (ccfItems.length > 0) {
      const { entries } = await refreshItemsRank(ccfItems, options);
      for (const { item } of entries) updated.add(item);
    }

    if (shouldCancel() || !hasBundledCASSnapshot()) return;
    await ensureCASCatalog();
    if (shouldCancel()) return;

    const version = getCASCatalogVersion();
    const casItems = items.filter(
      (item) => !getStoredCASState(item, version, fingerprintOptions),
    );
    if (casItems.length > 0) {
      const { entries } = await refreshCASItems(casItems, options);
      for (const { item } of entries) updated.add(item);
    }
  } finally {
    if (!shouldCancel() && updated.size > 0) softRefreshItemsView([...updated]);
  }
}

async function processQueue(runGeneration: number) {
  if (processing || pendingIDs.size === 0) return;
  if (isClassificationRunning() || isBackgroundWarmupRunning()) {
    schedule();
    return;
  }

  processing = true;
  const ids = [...pendingIDs];
  pendingIDs.clear();
  try {
    if (!getAutoClassifyNewItems()) return;

    const items = await getQueuedItems(ids);
    if (!isCurrent(runGeneration) || !getAutoClassifyNewItems()) return;
    if (items.length === 0) return;

    const release = isBackgroundWarmupRunning() ? undefined : tryStartClassification();
    if (!release) {
      for (const id of ids) pendingIDs.add(id);
      return;
    }
    try {
      await classifyItems(items, runGeneration);
    } finally {
      release();
    }
  } catch (error) {
    if (isCurrent(runGeneration)) {
      ztoolkit.log("CCF/CAS automatic recognition failed", error);
    }
  } finally {
    processing = false;
    if (isCurrent(generation) && pendingIDs.size > 0 && !cancelTimer) schedule();
  }
}

export function startAutoSync(): void {
  enabled = true;
}

export function isAutoSyncRunning(): boolean {
  return processing;
}

export function enqueueAutoClassifyItems(ids: Array<string | number>): void {
  if (!isCurrent(generation)) return;
  for (const id of ids) {
    const itemID = Number(id);
    if (Number.isSafeInteger(itemID) && itemID > 0) pendingIDs.add(itemID);
  }
  if (pendingIDs.size > 0) schedule();
}

export function shutdownAutoSync(): void {
  enabled = false;
  generation += 1;
  cancelTimer?.();
  cancelTimer = undefined;
  pendingIDs.clear();
}
