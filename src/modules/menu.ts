import { config } from "../../package.json";
import {
  cancelBackgroundWarmup,
  isBackgroundWarmupRunning,
  stopBackgroundWarmup,
} from "./backgroundWarmup";
import {
  ensureCASCatalog,
  getCASCatalogVersion,
  hasBundledCASSnapshot,
} from "./casCatalog";
import { formatCASItemDiagnostics } from "./casDiagnostics";
import {
  casJournalToManualResult,
  openManualCASJournalSelector,
} from "./casManualSelector";
import { filterCASItemsByDisplayStatus, refreshCASItems } from "./casService";
import {
  ignoreCASItems,
  saveCASMatchResults,
  saveManualCASMatches,
} from "./casStorage";
import { CASJournal } from "./casTypes";
import { isClassificationRunning, tryStartClassification } from "./classificationTask";
import { formatItemDiagnostics } from "./diagnostics";
import {
  cancelInitialization,
  isInitializationRunning,
  isRegularTopLevelItem,
} from "./initialization";
import { isCASApplicableItem, resolveJournalIdentityCandidates } from "./journalIdentity";
import {
  getVenueKindLabel,
  groupVenuesForBrowse,
  openManualVenueSelector,
  venueToManualResult,
} from "./manualSelector";
import { openPreferencesPane } from "./preferences";
import { filterItemsByDisplayStatus, refreshItemsRank } from "./rankService";
import { getStoredState, ignoreItems, saveManualMatches } from "./storage";
import { CCFKind, CCFRank, CCFVenue } from "./types";
import { resolveVenueCandidates } from "./venueResolver";
import { getWindowZoteroPane, softRefreshItemsView } from "./viewRefresh";

const REFRESH_YIELD_EVERY = 10;
const REFRESH_SAVE_BATCH_SIZE = 500;
const PROGRESS_UPDATE_EVERY = 25;
const PLUGIN_MENU_ICON =
  "chrome://" + config.addonRef + "/content/icons/ccf-cas-48.png";
const ITEM_MENU_ID = "ccf-for-zotero-menu";
const TOOLS_MENU_ID = "ccf-for-zotero-tools-menu";

type Ranking = "CCF" | "CAS";

interface RefreshOptions {
  rankings: Ranking[];
  pendingOnly?: boolean;
  replaceCachedStates?: boolean;
}

interface RefreshJob {
  rankings: Ranking[];
  cancelRequested: boolean;
  progressWindow?: ReturnType<typeof createProgressWindow>;
  finished: Promise<void>;
}

const bothRankings: Ranking[] = ["CCF", "CAS"];
let activeRefreshJob: RefreshJob | undefined;

const text = {
  root: "CCF/CAS 分级助手",
  combinedRefresh: "刷新所选条目的 CCF 和 CAS",
  combinedPending: "只刷新待确认（Unknown / None）",
  settings: "打开 CCF/CAS 设置...",
  taskGroup: "后台任务控制",
  cancelRefresh: "取消当前刷新",
  cancelInitialization: "取消初始化",
  cancelWarmup: "取消后台准备",
  refresh: "刷新所选条目",
  clearAndRefresh: "强制重新识别自动结果（保留手动）",
  diagnostics: "显示识别诊断",
  ignore: "忽略所选条目",
  restore: "恢复自动匹配（移除手动与忽略）",
  ccfGroup: "CCF 分级",
  casGroup: "CAS 中科院分区",
  ccfPending: "只刷新 Unknown / CCF None",
  casPending: "只刷新 Unknown / CAS None",
  manualCCF: "搜索会议/期刊并设置...",
  browse: "按分类浏览手动设置...",
  manualCAS: "搜索期刊并手动设置...",
  markCASNone: "手动标记为 CAS None",
  noSelection: "没有选中可刷新的普通条目。",
  casNotApplicable: "CAS 中科院分区仅适用于期刊条目。",
  noSnapshot: "当前版本未内置可用 CAS 官方/授权快照；确认数据后再刷新。",
  refreshAlreadyRunning: "已有识别任务正在运行。请先取消当前任务或等待完成。",
  refreshCancelRequested: "正在取消，将保存已完成结果...",
};

function getSelectedRegularItems(win: Window): Zotero.Item[] {
  return (getWindowZoteroPane(win)?.getSelectedItems?.() || []).filter(isRegularTopLevelItem);
}

function alertUser(win: Window, message: string) {
  win.alert?.(message);
}

function yieldToZotero() {
  return new Promise<void>((resolve) => {
    if (typeof Zotero.setTimeout === "function") Zotero.setTimeout(resolve, 0);
    else setTimeout(resolve, 0);
  });
}

function truncate(value: string, maxLength = 36) {
  const chars = [...value.trim()];
  if (chars.length <= maxLength) return value.trim();
  return `${chars.slice(0, maxLength - 1).join("")}…`;
}

function formatErrorMessage(error: unknown) {
  let raw = "";
  if (error instanceof Error) {
    raw = error.message || error.name;
  } else if (typeof error === "string") {
    raw = error;
  } else if (error && typeof error === "object") {
    const candidate = error as { message?: unknown; name?: unknown; result?: unknown };
    raw = [candidate.message, candidate.name, candidate.result]
      .filter((value) => value !== undefined && value !== null && String(value))
      .map((value) => String(value))
      .join("：");
  }
  if (!raw || raw === "[object Object]") raw = "请查看 Zotero 错误日志";
  return truncate(raw, 90);
}

function createProgressWindow(win: Window, title: string, count: number) {
  try {
    return new ztoolkit.ProgressWindow(title, {
      window: win,
      closeOnClick: false,
      closeOtherProgressWindows: true,
    })
      .createLine({ text: `准备刷新 ${count} 个条目`, progress: 0 })
      .show(-1);
  } catch (error) {
    ztoolkit.log("Could not open CCF/CAS refresh progress window", error);
    return undefined;
  }
}

function updateProgressWindow(
  progressWindow: RefreshJob["progressWindow"],
  line: { type?: string; text?: string; progress?: number },
  closeAfterMs?: number,
) {
  if (!progressWindow) return;
  try {
    progressWindow.changeLine(line);
    if (closeAfterMs !== undefined) progressWindow.startCloseTimer(closeAfterMs);
  } catch (error) {
    ztoolkit.log("Could not update CCF/CAS refresh progress window", error);
  }
}

function isRefreshBlocked() {
  return isClassificationRunning() || isInitializationRunning() ||
    isBackgroundWarmupRunning() || Boolean(activeRefreshJob);
}

function canChangeClassification(win: Window) {
  if (!isRefreshBlocked()) return true;
  alertUser(win, text.refreshAlreadyRunning);
  return false;
}

function canCancelRefresh(ranking?: Ranking) {
  return Boolean(
    activeRefreshJob &&
    !activeRefreshJob.cancelRequested &&
    (!ranking || activeRefreshJob.rankings.includes(ranking)),
  );
}

function cancelActiveRefresh(ranking?: Ranking) {
  if (!activeRefreshJob || !canCancelRefresh(ranking)) return;
  activeRefreshJob.cancelRequested = true;
  updateProgressWindow(activeRefreshJob.progressWindow, {
    text: text.refreshCancelRequested,
  });
}

export async function stopMenuRefresh(): Promise<void> {
  const job = activeRefreshJob;
  if (!job) return;
  cancelActiveRefresh();
  await job.finished;
}

function formatRefreshSummary(
  ranking: Ranking,
  result: {
    entries: Array<{
      result: { status: string; trackType?: string; conflictReason?: string };
    }>;
    processed: number;
  },
) {
  let matched = 0;
  let plainNone = 0;
  let nonMain = 0;
  let ambiguous = 0;
  let preprint = 0;
  let notApplicable = 0;
  let dataMissing = 0;
  let unknown = 0;
  for (const { result: entry } of result.entries) {
    if (entry.status === "matched") matched += 1;
    else if (entry.status === "none") {
      if (entry.trackType && entry.trackType !== "main") nonMain += 1;
      else plainNone += 1;
    } else if (entry.status === "not-listed") {
      if (entry.conflictReason === "ambiguous") ambiguous += 1;
      else plainNone += 1;
    } else if (entry.status === "preprint") preprint += 1;
    else if (entry.status === "not-applicable") notApplicable += 1;
    else if (entry.status === "data-missing") dataMissing += 1;
    else if (entry.status === "unknown") unknown += 1;
  }
  const skipped = result.processed - result.entries.length;
  const details = [`匹配 ${matched}`];
  if (ranking === "CCF") {
    if (nonMain) details.push(`非主会 ${nonMain}`);
    details.push(`None ${plainNone}`, `Preprint ${preprint}`);
  } else {
    if (ambiguous) details.push(`待确认 ${ambiguous}`);
    details.push(`None ${plainNone}`, `N/A ${notApplicable}`);
    if (dataMissing) details.push(`数据未内置 ${dataMissing}`);
  }
  details.push(`Unknown ${unknown}`);
  if (skipped) details.push(`跳过手动设置或忽略 ${skipped} 条`);
  return `${ranking} 更新 ${result.entries.length} 条（${details.join("，")}）`;
}

async function refreshSelected(win: Window, options: RefreshOptions) {
  const items = getSelectedRegularItems(win);
  if (items.length === 0) {
    alertUser(win, text.noSelection);
    return;
  }
  if (!canChangeClassification(win)) return;
  if (options.rankings.length === 1 && options.rankings[0] === "CAS" && !hasBundledCASSnapshot()) {
    alertUser(win, text.noSnapshot);
    return;
  }

  const release = tryStartClassification();
  if (!release) {
    alertUser(win, text.refreshAlreadyRunning);
    return;
  }
  const title = `${options.rankings.join("/")} 分级刷新`;
  let finishJob!: () => void;
  const finished = new Promise<void>((resolve) => { finishJob = resolve; });
  const job: RefreshJob = { rankings: options.rankings, cancelRequested: false, finished };
  activeRefreshJob = job;
  job.progressWindow = createProgressWindow(win, title, items.length);
  const changed = new Set<Zotero.Item>();
  const summaries: string[] = [];
  const stages = options.rankings.length * (options.pendingOnly ? 2 : 1);
  let stage = 0;
  let progress = 0;
  let lastViewRefreshAt = Date.now();

  const report = (ranking: Ranking, action: string) =>
    async (done: number, total: number, item: Zotero.Item) => {
      progress = Math.round(((stage + done / total) / stages) * 100);
      if (done === 1 || done === total || done % PROGRESS_UPDATE_EVERY === 0) {
        updateProgressWindow(job.progressWindow, {
          text: job.cancelRequested
            ? text.refreshCancelRequested
            : `${ranking} ${action} ${done}/${total}：${truncate(item.getField("title") || `条目 ${item.id}`)}`,
          progress,
        });
      }
      if (done % REFRESH_YIELD_EVERY === 0) await yieldToZotero();
    };

  const finish = (message: string, type: string, closeAfterMs: number) => {
    if (job.progressWindow) {
      updateProgressWindow(job.progressWindow, { text: message, type, progress }, closeAfterMs);
    } else {
      alertUser(win, message);
    }
  };

  try {
    const warmup = stopBackgroundWarmup();
    if (warmup) await warmup;
    for (const ranking of options.rankings) {
      if (job.cancelRequested) break;
      let toRefresh = items;

      if (options.pendingOnly) {
        const filterOptions = {
          shouldCancel: () => job.cancelRequested,
          onProgress: report(ranking, "筛选"),
        };
        const filtered = ranking === "CCF"
          ? await filterItemsByDisplayStatus(items, ["unknown", "none"], filterOptions)
          : await filterCASItemsByDisplayStatus(items, ["unknown", "not-listed"], filterOptions);
        if (filtered.cancelled) break;
        stage += 1;
        toRefresh =
          ranking === "CCF"
            ? filtered.items.filter((item) => {
                const state = getStoredState(item, { validateInputFingerprint: false });
                if (!state || state.status !== "none") return true;
                const resolvedNonMain =
                  state.trackType &&
                  state.trackType !== "main" &&
                  state.trackType !== "unknown" &&
                  Boolean(state.parentAbbr) &&
                  !state.conflictReason;
                return !resolvedNonMain;
              })
            : filtered.items;
      }

      if (toRefresh.length) {
        const reportRefresh = report(ranking, "正在刷新");
        const refreshOptions = {
          saveBatchSize: REFRESH_SAVE_BATCH_SIZE,
          preserveManual: !options.replaceCachedStates,
          shouldCancel: () => job.cancelRequested,
          onProgress: async (done: number, total: number, item: Zotero.Item) => {
            changed.add(item);
            await reportRefresh(done, total, item);
            const now = Date.now();
            if (!win.closed && options.rankings.length === 1 && now - lastViewRefreshAt >= 750) {
              lastViewRefreshAt = now;
              softRefreshItemsView([item], win);
            }
          },
        };
        const result = ranking === "CCF"
          ? await refreshItemsRank(toRefresh, refreshOptions)
          : await refreshCASItems(toRefresh, refreshOptions);
        summaries.push(formatRefreshSummary(ranking, result));
        if (result.cancelled) break;
      }
      stage += 1;
    }

    const summary = summaries.join("；");
    if (job.cancelRequested) {
      finish(summary ? `已取消。${summary}` : "已取消刷新。", "default", 5000);
    } else {
      progress = 100;
      finish(summary || "所选条目没有待确认的自动识别结果。", "success", 4000);
    }
  } catch (error) {
    ztoolkit.log("CCF/CAS refresh failed", error);
    finish(`刷新失败：${formatErrorMessage(error)}`, "fail", 6000);
  } finally {
    if (!win.closed && changed.size) softRefreshItemsView([...changed], win);
    activeRefreshJob = undefined;
    release();
    finishJob();
  }
}

async function showDiagnostics(win: Window, ranking: Ranking) {
  const item = getSelectedRegularItems(win)[0];
  if (!item) {
    alertUser(win, text.noSelection);
    return;
  }
  try {
    if (ranking === "CAS") await ensureCASCatalog();
    alertUser(win, ranking === "CCF" ? formatItemDiagnostics(item) : formatCASItemDiagnostics(item));
  } catch (error) {
    ztoolkit.log("Could not show CCF/CAS item diagnostics", error);
    alertUser(win, `无法显示识别诊断：${formatErrorMessage(error)}`);
  }
}

function setManualVenue(win: Window, items: Zotero.Item[], venue: CCFVenue) {
  saveManualMatches(items, venueToManualResult(venue));
  softRefreshItemsView(items, win);
  const name = venue.abbr || venue.fullName;
  alertUser(win, `已为 ${items.length} 个条目设置为 CCF ${venue.rank} | ${name}。`);
}

async function selectManualVenue(win: Window) {
  const items = getSelectedRegularItems(win);
  if (items.length === 0) {
    alertUser(win, text.noSelection);
    return;
  }
  if (!canChangeClassification(win)) return;
  const query = resolveVenueCandidates(items[0]).candidates[0]?.value || "";
  const venue = await openManualVenueSelector(win, query);
  if (venue && canChangeClassification(win)) setManualVenue(win, items, venue);
}

function getSelectedCASItems(win: Window): Zotero.Item[] {
  const items = getSelectedRegularItems(win).filter(isCASApplicableItem);
  if (items.length === 0) alertUser(win, text.casNotApplicable);
  return items;
}

function getCASQuery(item: Zotero.Item): string {
  const candidates = resolveJournalIdentityCandidates(item);
  return candidates.find((candidate) => candidate.kind !== "issn")?.value ||
    candidates[0]?.value || "";
}

async function selectManualCASJournal(win: Window) {
  const items = getSelectedCASItems(win);
  if (!items.length || !canChangeClassification(win)) return;
  if (!hasBundledCASSnapshot()) {
    alertUser(win, text.noSnapshot);
    return;
  }
  const journal = await openManualCASJournalSelector(win, getCASQuery(items[0]));
  if (!journal || !canChangeClassification(win)) return;
  setManualCASJournal(win, items, journal);
}

function setManualCASJournal(win: Window, items: Zotero.Item[], journal: CASJournal) {
  const result = casJournalToManualResult(journal);
  saveManualCASMatches(items, result, getCASCatalogVersion());
  softRefreshItemsView(items, win);
  const zone = result.majorPlacements?.[0]?.zone || result.minorPlacements?.[0]?.zone || "?";
  alertUser(win, `已为 ${items.length} 个条目设置为 CAS ${zone}区 | ${journal.abbreviation || journal.title}。`);
}

function markSelectedCASNone(win: Window) {
  const items = getSelectedCASItems(win);
  if (!items.length || !canChangeClassification(win)) return;

  saveCASMatchResults(
    items.map((item) => {
      const venueText = resolveJournalIdentityCandidates(item).find(
        (candidate) => candidate.kind !== "issn",
      )?.value || item.getField("title") || `条目 ${item.id}`;
      return {
        item,
        result: {
          status: "not-listed",
          source: "manual",
          venueText,
          matchedField: "manual",
          matchedValue: venueText,
          matchMethod: "用户手动标记 CAS None",
          confidence: 1,
        },
      };
    }),
    getCASCatalogVersion(),
  );
  softRefreshItemsView(items, win);
  alertUser(win, `已将 ${items.length} 个条目标记为 CAS None。`);
}

function ignoreSelected(win: Window, ranking: Ranking) {
  if (!canChangeClassification(win)) return;
  const items = ranking === "CCF" ? getSelectedRegularItems(win) : getSelectedCASItems(win);
  if (items.length === 0) {
    if (ranking === "CCF") alertUser(win, text.noSelection);
    return;
  }
  if (ranking === "CCF") ignoreItems(items);
  else ignoreCASItems(items);
  softRefreshItemsView(items, win);
  alertUser(win, `已忽略 ${items.length} 个条目的 ${ranking} 分级。`);
}

function setMenuItemDisabled(item: Element, disabled: boolean) {
  if (disabled) item.setAttribute("disabled", "true");
  else item.removeAttribute("disabled");
}

function onPopupShowing(popup: Element, update: () => void) {
  popup.addEventListener("popupshowing", (event: Event) => {
    if (event.target === popup) update();
  });
}

function appendMenuItem(doc: Document, popup: Element, label: string, onCommand: () => void) {
  const item = doc.createXULElement("menuitem");
  item.setAttribute("label", label);
  item.addEventListener("command", onCommand);
  popup.appendChild(item);
  return item;
}

function appendMenuSubmenu(doc: Document, popup: Element, label: string) {
  const menu = doc.createXULElement("menu");
  menu.setAttribute("label", label);
  const submenu = doc.createXULElement("menupopup");
  menu.appendChild(submenu);
  popup.appendChild(menu);
  return { menu, popup: submenu };
}

const kindOrder: CCFKind[] = ["conference", "journal"];
const rankOrder: CCFRank[] = ["A", "B", "C", "T1", "T2", "T3"];
let browseData: {
  groups: ReturnType<typeof groupVenuesForBrowse>;
  abbrCounts: Map<string, number>;
} | undefined;

function countVenueAbbrs(groups: ReturnType<typeof groupVenuesForBrowse>) {
  const counts = new Map<string, number>();
  for (const categories of groups.values()) {
    for (const ranks of categories.values()) {
      for (const venues of ranks.values()) {
        for (const { abbr } of venues) counts.set(abbr, (counts.get(abbr) || 0) + 1);
      }
    }
  }
  return counts;
}

function appendBrowseMenu(doc: Document, win: Window, popup: Element) {
  const browse = appendMenuSubmenu(doc, popup, text.browse);
  let built = false;
  onPopupShowing(browse.popup, () => {
    if (built) return;
    if (!browseData) {
      const groups = groupVenuesForBrowse();
      browseData = { groups, abbrCounts: countVenueAbbrs(groups) };
    }
    const { groups, abbrCounts } = browseData;
    for (const kind of kindOrder) {
      const categoryMap = groups.get(kind);
      if (!categoryMap) continue;
      const kindPopup = appendMenuSubmenu(doc, browse.popup, getVenueKindLabel(kind)).popup;
      const categories = [...categoryMap.entries()].sort(([a], [b]) => a.localeCompare(b, "zh-CN"));
      for (const [category, rankMap] of categories) {
        const categoryPopup = appendMenuSubmenu(doc, kindPopup, category).popup;
        for (const rank of rankOrder) {
          const venues = rankMap.get(rank);
          if (!venues?.length) continue;
          const rankPopup = appendMenuSubmenu(doc, categoryPopup, `CCF ${rank}`).popup;
          for (const venue of venues) {
            const baseName = venue.abbr || venue.fullName;
            const label =
              venue.abbr && (abbrCounts.get(venue.abbr) || 0) > 1
                ? `${venue.abbr} - ${venue.fullName}`
                : baseName;
            const item = appendMenuItem(doc, rankPopup, label, () => {
              const items = getSelectedRegularItems(win);
              if (!items.length) alertUser(win, text.noSelection);
              else if (canChangeClassification(win)) setManualVenue(win, items, venue);
            });
            item.setAttribute("tooltiptext", venue.fullName);
          }
        }
      }
    }
    built = true;
  });
  return browse.menu;
}

function appendRankingMenu(doc: Document, win: Window, root: Element, ranking: Ranking) {
  const isCCF = ranking === "CCF";
  const { popup } = appendMenuSubmenu(doc, root, isCCF ? text.ccfGroup : text.casGroup);
  const rankings = [ranking];
  const replaceCachedStates = () => void refreshSelected(win, { rankings, replaceCachedStates: true });
  const refresh = appendMenuItem(doc, popup, text.refresh, () =>
    void refreshSelected(win, { rankings }),
  );
  const pending = appendMenuItem(doc, popup, isCCF ? text.ccfPending : text.casPending, () =>
    void refreshSelected(win, { rankings, pendingOnly: true }),
  );
  const clear = appendMenuItem(doc, popup, text.clearAndRefresh, () =>
    void refreshSelected(win, { rankings }),
  );
  const cancel = appendMenuItem(doc, popup, text.cancelRefresh, () => cancelActiveRefresh(ranking));

  popup.appendChild(doc.createXULElement("menuseparator"));
  appendMenuItem(doc, popup, text.diagnostics, () => void showDiagnostics(win, ranking));
  const manual = appendMenuItem(doc, popup, isCCF ? text.manualCCF : text.manualCAS, () => {
    if (isCCF) void selectManualVenue(win);
    else void selectManualCASJournal(win);
  });
  const manualAction = isCCF
    ? appendBrowseMenu(doc, win, popup)
    : appendMenuItem(doc, popup, text.markCASNone, () => markSelectedCASNone(win));

  popup.appendChild(doc.createXULElement("menuseparator"));
  const ignore = appendMenuItem(doc, popup, text.ignore, () => ignoreSelected(win, ranking));
  const restore = appendMenuItem(doc, popup, text.restore, replaceCachedStates);
  onPopupShowing(popup, () => {
    const busy = isRefreshBlocked();
    const manualDisabled = busy || (!isCCF && !getSelectedRegularItems(win).some(isCASApplicableItem));
    for (const item of [refresh, pending, clear, restore]) setMenuItemDisabled(item, busy);
    for (const item of [manual, manualAction, ignore]) setMenuItemDisabled(item, manualDisabled);
    setMenuItemDisabled(cancel, !canCancelRefresh(ranking));
  });
}

function appendPluginMenuSections(doc: Document, win: Window, popup: Element) {
  const refresh = appendMenuItem(doc, popup, text.combinedRefresh, () =>
    void refreshSelected(win, { rankings: bothRankings }),
  );
  const pending = appendMenuItem(doc, popup, text.combinedPending, () =>
    void refreshSelected(win, { rankings: bothRankings, pendingOnly: true }),
  );
  popup.appendChild(doc.createXULElement("menuseparator"));
  appendRankingMenu(doc, win, popup, "CCF");
  appendRankingMenu(doc, win, popup, "CAS");
  popup.appendChild(doc.createXULElement("menuseparator"));
  const settings = appendMenuItem(doc, popup, text.settings, () => {
    if (activeRefreshJob) {
      alertUser(win, text.refreshAlreadyRunning);
    } else if (!openPreferencesPane()) {
      alertUser(win, "无法打开 CCF/CAS 设置，请查看 Zotero 错误日志。");
    }
  });

  const tasks = appendMenuSubmenu(doc, popup, text.taskGroup);
  const cancelRefresh = appendMenuItem(doc, tasks.popup, text.cancelRefresh, () => cancelActiveRefresh());
  const cancelInit = appendMenuItem(doc, tasks.popup, text.cancelInitialization, cancelInitialization);
  const cancelWarmup = appendMenuItem(doc, tasks.popup, text.cancelWarmup, cancelBackgroundWarmup);
  const updateTasks = () => {
    const canCancel = canCancelRefresh();
    const initializing = isInitializationRunning();
    const preparing = isBackgroundWarmupRunning();
    setMenuItemDisabled(cancelRefresh, !canCancel);
    setMenuItemDisabled(cancelInit, !initializing);
    setMenuItemDisabled(cancelWarmup, !preparing);
    setMenuItemDisabled(tasks.menu, !canCancel && !initializing && !preparing);
  };
  onPopupShowing(tasks.popup, updateTasks);
  onPopupShowing(popup, () => {
    const busy = isRefreshBlocked();
    for (const item of [refresh, pending]) setMenuItemDisabled(item, busy);
    setMenuItemDisabled(settings, Boolean(activeRefreshJob));
    updateTasks();
  });
}

function removeMenu(doc: Document, id: string) {
  for (const menu of doc.querySelectorAll(`#${id}`)) menu.remove();
}

export function unregisterMenus(win: Window): void {
  removeMenu(win.document, ITEM_MENU_ID);
  removeMenu(win.document, TOOLS_MENU_ID);
}

function registerMenu(win: Window, parent: Element, id: string) {
  const doc = win.document;
  const { menu, popup } = appendMenuSubmenu(doc, parent, text.root);
  menu.setAttribute("id", id);
  menu.setAttribute("class", "menu-iconic");
  menu.setAttribute("image", PLUGIN_MENU_ICON);
  appendPluginMenuSections(doc, win, popup);
}

export function registerRightClickMenu(win: Window) {
  const doc = win.document;
  removeMenu(doc, ITEM_MENU_ID);
  const parent = doc.getElementById("zotero-itemmenu");
  if (parent) registerMenu(win, parent, ITEM_MENU_ID);
}

export function registerToolsMenu(win: Window) {
  const doc = win.document;
  removeMenu(doc, TOOLS_MENU_ID);
  const parent = doc.getElementById("menu_ToolsPopup") || doc.getElementById("tools-menu-popup");
  if (parent) registerMenu(win, parent, TOOLS_MENU_ID);
  else ztoolkit.log("Could not find Zotero Tools menu for CCF controls");
}
