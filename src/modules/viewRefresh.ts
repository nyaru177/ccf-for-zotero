type RefreshTarget = Zotero.Item | string | number | undefined | null;

const MAX_DIRECT_ROW_LOOKUPS = 250;
const RANK_COLUMN_KEYS = ["ccfForZoteroRank", "ccfForZoteroCAS"];

function getPaneFromWindow(win?: Window) {
  const mainWindow = win as _ZoteroTypes.MainWindow | undefined;
  return mainWindow?.ZoteroPane ?? mainWindow?.ZoteroPane_Local;
}

export function getWindowZoteroPane(win?: Window): ReturnType<typeof Zotero.getActiveZoteroPane> {
  return getPaneFromWindow(win) ?? Zotero.getActiveZoteroPane?.();
}

function refreshOpenViews(win: Window | undefined, refresh: (itemsView: any) => boolean) {
  const panes = new Set<ReturnType<typeof getWindowZoteroPane> | undefined>();
  try {
    if (win) {
      panes.add(getWindowZoteroPane(win));
    } else {
      for (const mainWindow of Zotero.getMainWindows?.() ?? []) {
        if (!mainWindow.closed) panes.add(getPaneFromWindow(mainWindow));
      }
    }
  } catch (error) {
    ztoolkit.log("Could not collect Zotero main window panes", error);
  }
  if (!win) {
    try {
      panes.add(Zotero.getActiveZoteroPane?.());
    } catch (error) {
      ztoolkit.log("Could not get the active Zotero pane", error);
    }
  }

  let refreshed = false;
  for (const pane of panes) {
    try {
      if (pane?.itemsView && refresh(pane.itemsView)) refreshed = true;
    } catch (error) {
      ztoolkit.log("Could not refresh Zotero item view", error);
    }
  }
  return refreshed;
}

function callViewMethod(
  target: any,
  method: string,
  args: unknown[] = [],
  after?: () => void,
): boolean {
  if (typeof target?.[method] !== "function") return false;
  try {
    const result = target[method](...args);
    if (result && typeof result.then === "function") {
      void Promise.resolve(result)
        .then(after)
        .catch((error) => {
          ztoolkit.log(`Could not refresh Zotero item view via ${method}`, error);
        });
    } else {
      after?.();
    }
    return true;
  } catch (error) {
    ztoolkit.log(`Could not refresh Zotero item view via ${method}`, error);
    return false;
  }
}

function sortRankingColumn(itemsView: any, numericIDs?: number[]) {
  const dataKey = itemsView._sortedColumn?.dataKey;
  if (
    typeof dataKey === "string" &&
    RANK_COLUMN_KEYS.some((key) => dataKey.startsWith(key) || dataKey.endsWith(key))
  ) {
    callViewMethod(itemsView, "sort", [numericIDs]);
  }
}

function getTargetItemID(target: RefreshTarget): string | undefined {
  if (target === undefined || target === null) return undefined;
  if (typeof target === "string" || typeof target === "number") {
    return String(target);
  }
  if (typeof (target as Zotero.Item).id === "number") {
    return String((target as Zotero.Item).id);
  }
  return undefined;
}

function getRowIndexByItemID(itemsView: any, itemID: string): number | undefined {
  if (typeof itemsView?.getRowIndexByID !== "function") return undefined;
  for (const value of [itemID, Number(itemID)]) {
    if (value === "" || (typeof value === "number" && !Number.isFinite(value))) {
      continue;
    }
    try {
      const rowIndex = itemsView.getRowIndexByID(value);
      if (
        rowIndex !== false &&
        rowIndex !== undefined &&
        rowIndex !== null &&
        Number(rowIndex) >= 0
      ) {
        return Number(rowIndex);
      }
    } catch {
      // Zotero builds differ on whether item IDs are strings or numbers.
    }
  }
  return undefined;
}

function getRowItemID(row: any): string | undefined {
  const candidates = [
    row?.ref?.id,
    row?.item?.id,
    row?.data?.item?.id,
    row?.id,
    row?.itemID,
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== null) {
      return String(candidate);
    }
  }
  return undefined;
}

function invalidateVisibleRowsByID(
  itemsView: any,
  tree: any,
  itemIDs: Set<string>,
): boolean {
  if (
    typeof tree?.getFirstVisibleRow !== "function" ||
    typeof tree?.getLastVisibleRow !== "function" ||
    typeof itemsView?.getRow !== "function"
  ) {
    return false;
  }

  try {
    const first = Math.max(0, Number(tree.getFirstVisibleRow()));
    const last = Math.max(first, Number(tree.getLastVisibleRow()));
    let refreshed = false;
    for (let rowIndex = first; rowIndex <= last; rowIndex++) {
      const rowItemID = getRowItemID(itemsView.getRow(rowIndex));
      if (!rowItemID || !itemIDs.has(rowItemID)) continue;
      if (typeof tree.invalidateRow === "function") {
        tree.invalidateRow(rowIndex);
      } else if (typeof itemsView.invalidateRow === "function") {
        itemsView.invalidateRow(rowIndex);
      } else {
        return false;
      }
      refreshed = true;
    }
    return refreshed;
  } catch (error) {
    ztoolkit.log("Could not invalidate visible Zotero item rows", error);
    return false;
  }
}

function collectTargetItemIDs(targets: RefreshTarget[]): Set<string> {
  const itemIDs = new Set<string>();
  for (const target of targets) {
    const itemID = getTargetItemID(target);
    if (itemID) itemIDs.add(itemID);
  }
  return itemIDs;
}

function repaintItemRows(itemsView: any, itemIDs: Set<string>): boolean {
  const tree = itemsView.tree ?? itemsView._tree;
  if (itemIDs.size > MAX_DIRECT_ROW_LOOKUPS) {
    return (
      invalidateVisibleRowsByID(itemsView, tree, itemIDs) ||
      callViewMethod(tree, "invalidate") ||
      callViewMethod(itemsView, "invalidate")
    );
  }

  let refreshed = false;
  for (const itemID of itemIDs) {
    const rowIndex = getRowIndexByItemID(itemsView, itemID);
    if (rowIndex === undefined) continue;
    if (
      callViewMethod(tree, "invalidateRow", [rowIndex]) ||
      callViewMethod(itemsView, "invalidateRow", [rowIndex])
    ) {
      refreshed = true;
    }
  }
  return refreshed;
}

export function invalidateItemRows(targets: RefreshTarget[], win?: Window): boolean {
  const itemIDs = collectTargetItemIDs(targets);
  if (!itemIDs.size) return false;
  const numericIDs = [...new Set([...itemIDs].filter((id) => /^\d+$/.test(id)).map(Number))]
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  return refreshOpenViews(win, (itemsView) => {
    const cacheCleared = callViewMethod(itemsView, "invalidateRowCache", [numericIDs]);
    const refreshed = repaintItemRows(itemsView, itemIDs);
    if (cacheCleared && refreshed && numericIDs.length) {
      sortRankingColumn(itemsView, numericIDs);
    }
    return refreshed;
  });
}

function repaintFullView(itemsView: any): boolean {
  return (
    callViewMethod(itemsView.tree, "invalidate") ||
    callViewMethod(itemsView._tree, "invalidate") ||
    callViewMethod(itemsView, "invalidate")
  );
}

export function softRefreshItemsView(targets: RefreshTarget[] = [], win?: Window): boolean {
  if (targets.length) return invalidateItemRows(targets, win);
  return refreshOpenViews(win, (itemsView) => {
    const cacheCleared = callViewMethod(itemsView, "invalidateRowCache", [true]);
    const refreshed = repaintFullView(itemsView);
    if (cacheCleared && refreshed) sortRankingColumn(itemsView);
    return refreshed;
  });
}

export function refreshItemsViewAndMaintainSelection(
  targets: RefreshTarget[] = [],
  win?: Window,
): boolean {
  if (targets.length) return invalidateItemRows(targets, win);
  return refreshOpenViews(win, (itemsView) => {
    const cacheCleared = callViewMethod(itemsView, "invalidateRowCache", [true]);
    const sort = cacheCleared ? () => sortRankingColumn(itemsView) : undefined;
    if (
      callViewMethod(itemsView, "refreshAndMaintainSelection", [], sort) ||
      callViewMethod(itemsView, "refresh", [], sort)
    ) return true;
    const refreshed = repaintFullView(itemsView);
    if (refreshed) sort?.();
    return refreshed;
  });
}

export function getActiveViewIdentity(): string {
  const pane = Zotero.getActiveZoteroPane?.() as any;
  let libraryID = "";
  let collectionID = "";
  let savedSearchID = "";
  let groupID = "";

  try {
    libraryID = String(pane?.getSelectedLibraryID?.() ?? "");
  } catch {
    // The pane can be between collection-tree transitions.
  }
  try {
    collectionID = String(pane?.getSelectedCollection?.(true) ?? "");
  } catch {
    // Saved searches and group roots may not expose a collection ID.
  }
  try {
    savedSearchID = String(pane?.getSelectedSavedSearch?.(true) ?? "");
  } catch {
    // Optional API on older Zotero builds.
  }
  try {
    groupID = String(pane?.getSelectedGroup?.(true) ?? "");
  } catch {
    // Optional API on older Zotero builds.
  }

  return [libraryID, collectionID, savedSearchID, groupID].join("|");
}
