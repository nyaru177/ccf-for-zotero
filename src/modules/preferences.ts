import { config } from "../../package.json";
import {
  cancelInitialization,
  getInitializationProgress,
  getInitializationState,
  getSelectedInitializationItemCount,
  InitializationConfig,
  InitializationMode,
  InitializationOutcome,
  InitializationProgress,
  InitializationScope,
  isInitializationRunning,
  startInitialization,
} from "./initialization";
import type {
  CustomTrackPolicies,
  NonMainDisplayMode,
} from "./types";
import type {
  clearAutoCaches,
  getCacheStatistics,
  getCatalogInfo,
  getPluginSettings,
  subscribeCacheChanges,
  updatePluginSettings,
} from "./pluginPrefs";

export const PREFERENCE_PANE_ID = config.addonRef + "-preferences";
const PREFERENCE_PANE_SRC =
  "chrome://" + config.addonRef + "/content/preferences.xhtml";
const PREFERENCE_PANE_STYLESHEET =
  "chrome://" + config.addonRef + "/content/preferences.css";
const PROGRESS_POLL_INTERVAL = 250;
const IDLE_POLL_INTERVAL = 1000;
const SETTING_CONTROLS = {
  autoClassifyNewItems: "ccf-pref-auto-classify",
  startupWarmupEnabled: "ccf-pref-startup-warmup",
  distinguishNonMainInList: "ccf-pref-distinguish-non-main",
  showParentVenueInTooltip: "ccf-pref-show-parent-tooltip",
  includeNonMainInSort: "ccf-pref-include-non-main-sort",
} as const;

const NON_MAIN_MODE_RADIOS: ReadonlyArray<{ mode: NonMainDisplayMode; id: string }> = [
  { mode: "strict", id: "ccf-pref-non-main-mode-strict" },
  { mode: "enhanced", id: "ccf-pref-non-main-mode-enhanced" },
  { mode: "custom", id: "ccf-pref-non-main-mode-custom" },
];

const CUSTOM_POLICY_SELECTS: ReadonlyArray<{ key: keyof CustomTrackPolicies; id: string }> = [
  { key: "findings", id: "ccf-pref-custom-findings" },
  { key: "workshop", id: "ccf-pref-custom-workshop" },
  { key: "short", id: "ccf-pref-custom-short" },
  { key: "demo", id: "ccf-pref-custom-demo" },
];

export interface InitializationPreferencesAPI {
  getInitializationState: typeof getInitializationState;
  getInitializationProgress: typeof getInitializationProgress;
  isInitializationRunning: typeof isInitializationRunning;
  startInitialization: (
    config: InitializationConfig,
    contextWindow?: Window,
  ) => Promise<InitializationOutcome>;
  cancelInitialization: typeof cancelInitialization;
  getSelectedInitializationItemCount: typeof getSelectedInitializationItemCount;
  getPluginSettings: typeof getPluginSettings;
  updatePluginSettings: typeof updatePluginSettings;
  getCacheStatistics: typeof getCacheStatistics;
  clearAutoCaches: typeof clearAutoCaches;
  getCatalogInfo: typeof getCatalogInfo;
  subscribeCacheChanges?: typeof subscribeCacheChanges;
  openPreferences: () => Window | null;
}

interface ValueControl extends Element {
  value?: string;
  checked?: boolean;
}

let registeredPreferencePaneID: string | undefined;
let preferencePaneRegistration: Promise<void> | undefined;
const cleanupByWindow = new WeakMap<object, () => void>();

function log(message: string, error?: unknown) {
  if (typeof ztoolkit !== "undefined") ztoolkit.log(message, error);
}

export function getPreferencePaneOptions(): _ZoteroTypes._PreferencePaneOption {
  return {
    pluginID: config.addonID,
    id: PREFERENCE_PANE_ID,
    src: PREFERENCE_PANE_SRC,
    label: "CCF/CAS 分级助手",
    stylesheets: [PREFERENCE_PANE_STYLESHEET],
    defaultXUL: true,
  };
}

export async function registerPreferencesPane(): Promise<void> {
  if (registeredPreferencePaneID || preferencePaneRegistration) {
    return preferencePaneRegistration;
  }

  preferencePaneRegistration = (async () => {
    const preferencePanes = (Zotero as any).PreferencePanes;
    if (!preferencePanes || typeof preferencePanes.register !== "function") {
      log("Zotero PreferencePanes API is unavailable");
      return;
    }

    try {
      const registeredID = await Zotero.PreferencePanes.register(
        getPreferencePaneOptions(),
      );
      registeredPreferencePaneID = String(registeredID || PREFERENCE_PANE_ID);
    } catch (error) {
      log("Could not register CCF/CAS preference pane", error);
    }
  })();

  try {
    await preferencePaneRegistration;
  } finally {
    preferencePaneRegistration = undefined;
  }
}

export function unregisterPreferencesPane(): void {
  if (!registeredPreferencePaneID) return;
  try {
    Zotero.PreferencePanes.unregister(registeredPreferencePaneID);
  } catch (error) {
    log("Could not unregister CCF/CAS preference pane", error);
  } finally {
    registeredPreferencePaneID = undefined;
  }
}

export function openPreferencesPane(): Window | null {
  try {
    const utilities = (Zotero as any).Utilities;
    const internal = utilities?.Internal;
    if (typeof internal?.openPreferences !== "function") {
      log("Zotero openPreferences API is unavailable");
      return null;
    }
    return internal.openPreferences(PREFERENCE_PANE_ID) as Window | null;
  } catch (error) {
    log("Could not open CCF/CAS preference pane", error);
    return null;
  }
}

export function resolveInitializationPreferencesAPI(
  scope: any,
): InitializationPreferencesAPI | undefined {
  const directCandidate = scope?.addon?.api;
  if (directCandidate) {
    return directCandidate as InitializationPreferencesAPI;
  }

  const zoteroCandidate = scope?.Zotero?.[config.addonInstance]?.api;
  return zoteroCandidate as InitializationPreferencesAPI | undefined;
}

function getAddonAPI(): InitializationPreferencesAPI | undefined {
  return resolveInitializationPreferencesAPI(globalThis);
}

function getControl(root: Element, id: string): ValueControl | null {
  return root.querySelector("#" + id) as ValueControl | null;
}

function setControlDisabled(root: Element, id: string, disabled: boolean) {
  setAttribute(getControl(root, id), "disabled", disabled ? "disabled" : null);
}

function setAttribute(element: Element | null, name: string, value: string | null) {
  if (!element || element.getAttribute(name) === value) return;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

function setText(root: Element, id: string, value: string) {
  const element = getControl(root, id);
  if (element && element.textContent !== value) element.textContent = value;
}

function setValue(root: Element, id: string, value: string) {
  const control = getControl(root, id);
  if (control && control.value !== value) control.value = value;
}

function setChecked(root: Element, id: string, checked: boolean) {
  const control = getControl(root, id);
  if (control && control.checked !== checked) control.checked = checked;
}

function getControlValue(root: Element, id: string): string {
  const control = getControl(root, id);
  return String(control?.value || "").trim();
}

function isScope(value: string): value is InitializationScope {
  return (
    value === "current-collection" ||
    value === "user-library" ||
    value === "selected-items"
  );
}

function isMode(value: string): value is InitializationMode {
  return (
    value === "incremental" ||
    value === "pending-only" ||
    value === "force-auto"
  );
}

function getChecked(root: Element, id: string): boolean {
  return Boolean(getControl(root, id)?.checked);
}

export function getInitializationScopeLabel(selectedCount: number): string {
  return `主窗口当前选中的文献（${Math.max(0, selectedCount)}）`;
}

export function normalizeInitializationScope(
  scope: InitializationScope,
  selectedCount: number,
): InitializationScope {
  return scope === "selected-items" && selectedCount <= 0
    ? "current-collection"
    : scope;
}

function getSelectedCount(
  api: InitializationPreferencesAPI,
  prefWindow: Window,
): number {
  try {
    return Math.max(
      0,
      Number(api.getSelectedInitializationItemCount(prefWindow)) || 0,
    );
  } catch (error) {
    log("Could not update selected-items initialization scope", error);
    return 0;
  }
}

function readInitializationConfig(root: Element): InitializationConfig | undefined {
  const scopeValue = getControlValue(root, "ccf-init-scope");
  const modeValue = getControlValue(root, "ccf-init-mode");
  const includeCCF = getChecked(root, "ccf-init-ccf");
  const includeCAS = getChecked(root, "ccf-init-cas");
  if (!isScope(scopeValue) || !isMode(modeValue) || (!includeCCF && !includeCAS)) {
    return undefined;
  }
  return {
    scope: scopeValue,
    mode: modeValue,
    includeCCF,
    includeCAS,
  };
}

function applyLastConfiguration(
  root: Element,
  api: InitializationPreferencesAPI,
  prefWindow: Window,
) {
  try {
    const state = api.getInitializationState();
    if (state.lastScope && isScope(state.lastScope)) {
      setValue(root, "ccf-init-scope", normalizeInitializationScope(
        state.lastScope,
        getSelectedCount(api, prefWindow),
      ));
    }
    if (state.lastMode && isMode(state.lastMode)) {
      setValue(root, "ccf-init-mode", state.lastMode);
    }
    if (state.lastProjects?.length) {
      setChecked(root, "ccf-init-ccf", state.lastProjects.includes("CCF"));
      setChecked(root, "ccf-init-cas", state.lastProjects.includes("CAS"));
    }
  } catch (error) {
    log("Could not restore CCF/CAS initialization settings", error);
  }
}

function progressPercent(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
}

function setProgress(
  root: Element,
  id: string,
  done: number,
  total: number,
  status: InitializationProgress["status"],
) {
  const progress = getControl(root, id);
  const indeterminate = total <= 0 && (status === "running" || status === "cancelling");
  const value = total > 0 ? Math.min(done, total) : Number(status === "completed");
  setAttribute(progress, "hidden", status === "idle" ? "hidden" : null);
  setAttribute(progress, "max", String(Math.max(1, total)));
  setAttribute(progress, "value", indeterminate ? null : String(value));
}

function formatSummary(progress: InitializationProgress): string {
  const ccf = progress.summary.ccf;
  const cas = progress.summary.cas;
  const nonMain = ccf.nonMain ? `，非主会 ${ccf.nonMain}` : "";
  const casAmbiguous = cas.ambiguous ? `，待确认 ${cas.ambiguous}` : "";
  return (
    "CCF：匹配 " +
    ccf.matched +
    nonMain +
    "，None " +
    ccf.none +
    "，Preprint " +
    ccf.preprint +
    "，Unknown " +
    ccf.unknown +
    "；CAS：匹配 " +
    cas.matched +
    casAmbiguous +
    "，None " +
    cas.none +
    "，Unknown " +
    cas.unknown +
    "，N/A " +
    cas.notApplicable
  );
}

function formatStatus(progress: InitializationProgress): string {
  switch (progress.status) {
    case "running":
      return "正在初始化";
    case "cancelling":
      return "正在取消";
    case "completed":
      return "初始化完成";
    case "cancelled":
      return "初始化已取消";
    case "error":
      return "初始化失败";
    default:
      return "尚未运行批量任务";
  }
}

function formatError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "请查看 Zotero 错误日志。";
}

function renderProgress(
  root: Element,
  api: InitializationPreferencesAPI,
): { busy: boolean; status: InitializationProgress["status"] } {
  let progress: InitializationProgress;
  let running = false;
  try {
    progress = api.getInitializationProgress();
    running = api.isInitializationRunning();
  } catch (error) {
    setText(root, "ccf-init-status", "无法读取初始化状态");
    setText(root, "ccf-init-detail", formatError(error));
    return { busy: false, status: "error" };
  }

  setProgress(
    root,
    "ccf-init-overall-progress",
    progress.overallDone,
    progress.overallTotal,
    progress.status,
  );
  setProgress(
    root,
    "ccf-init-stage-progress",
    progress.stageDone,
    progress.stageTotal,
    progress.status,
  );
  const completedZeroLabel =
    progress.checkedCount === 0 && progress.stage === "无可处理条目"
      ? "0 篇文献"
      : progress.manualSkippedCount &&
          progress.manualSkippedCount > 0 &&
          progress.checkedCount &&
          progress.checkedCount > 0
        ? `已检查 ${progress.checkedCount} 篇 · 保留手动 ${progress.manualSkippedCount} 项`
        : progress.checkedCount && progress.checkedCount > 0
          ? `已检查 ${progress.checkedCount} 篇 · 无需更新`
          : "0/0 (100%)";
  const zeroTotalLabels = {
    idle: "空闲",
    running: "准备中",
    cancelling: "取消中",
    completed: completedZeroLabel,
    cancelled: "已取消",
    error: "失败",
  };
  setText(
    root,
    "ccf-init-overall-value",
    progress.overallTotal > 0
      ? progress.overallDone + "/" + progress.overallTotal + " (" +
        progressPercent(progress.overallDone, progress.overallTotal) + "%)"
      : zeroTotalLabels[progress.status],
  );
  setText(root, "ccf-init-stage", progress.stage || "等待开始");
  setText(root, "ccf-init-status", formatStatus(progress));
  setText(root, "ccf-init-detail", progress.detail || "");
  setAttribute(getControl(root, "ccf-init-detail"), "title", progress.detail || null);
  const idle = progress.status === "idle";
  setText(root, "ccf-init-summary", idle ? "" : formatSummary(progress));
  setAttribute(getControl(root, "ccf-init-progress-section"), "data-status", progress.status);
  setAttribute(getControl(root, "ccf-init-stage-line"), "hidden", idle ? "hidden" : null);

  const busy =
    running || progress.status === "running" || progress.status === "cancelling";
  setControlDisabled(root, "ccf-init-start", busy);
  setControlDisabled(
    root,
    "ccf-init-cancel",
    !running || progress.status === "cancelling",
  );
  return { busy, status: progress.status };
}

function renderSettings(
  root: Element,
  settings: ReturnType<typeof getPluginSettings>,
) {
  for (const key of Object.keys(SETTING_CONTROLS) as Array<keyof typeof SETTING_CONTROLS>) {
    if (key in settings && typeof settings[key] === "boolean") {
      setChecked(root, SETTING_CONTROLS[key], settings[key]);
    }
  }
  const mode = settings.nonMainDisplayMode || "enhanced";
  for (const entry of NON_MAIN_MODE_RADIOS) {
    setChecked(root, entry.id, mode === entry.mode);
  }
  setAttribute(
    getControl(root, "ccf-pref-custom-panel"),
    "hidden",
    mode === "custom" ? null : "hidden",
  );
  const policies = settings.customTrackPolicies;
  if (policies) {
    for (const entry of CUSTOM_POLICY_SELECTS) {
      if (policies[entry.key]) {
        setValue(root, entry.id, policies[entry.key]);
      }
    }
  }
}

function renderCacheInfo(root: Element, api: InitializationPreferencesAPI) {
  const stats = api.getCacheStatistics();
  const formatStats = ({ total, auto, manual }: typeof stats.ccf) =>
    `共 ${total} 条，自动 ${auto} 条，手动及忽略 ${manual} 条`;
  setText(root, "ccf-cache-stats", `全库缓存：CCF ${formatStats(stats.ccf)}｜CAS ${formatStats(stats.cas)}`);

  const { ccf, cas } = api.getCatalogInfo();
  setText(
    root,
    "ccf-catalog-info",
    `CCF ${ccf.version}（${ccf.venueCount} 项）｜CAS ${cas.version}（${cas.statusText}）`,
  );
}

export function attachInitializationPreferences(
  prefWindow: Window,
  root: Element,
  providedAPI?: InitializationPreferencesAPI,
): () => void {
  cleanupByWindow.get(prefWindow)?.();

  const api = providedAPI || getAddonAPI();
  if (!api) {
    setText(root, "ccf-init-status", "插件接口尚未就绪");
    setText(root, "ccf-init-detail", "请重新打开 Zotero 设置页面。");
    return () => {};
  }

  const pane = root.closest(".pane-container");
  const isHidden = () => Boolean(root.closest("[hidden]"));
  const listeners: Array<() => void> = [];
  let timer: number | undefined;
  let tickInterval: number | undefined;
  let cacheRefreshTimer: number | undefined;
  let lastStatus: InitializationProgress["status"] = "idle";
  let cleaned = false;
  let opened = false;

  const listen = (target: EventTarget | null, event: string, handler: EventListener) => {
    if (!target) return;
    target.addEventListener(event, handler);
    listeners.push(() => target.removeEventListener(event, handler));
  };
  const stopCacheRefreshTimer = () => {
    if (cacheRefreshTimer !== undefined) {
      prefWindow.clearTimeout?.(cacheRefreshTimer);
      cacheRefreshTimer = undefined;
    }
  };
  const stopPolling = () => {
    if (timer !== undefined) prefWindow.clearInterval(timer);
    timer = undefined;
    tickInterval = undefined;
  };
  const refreshCacheInfo = () => {
    try {
      renderCacheInfo(root, api);
    } catch (error) {
      setText(root, "ccf-cache-action-status", formatError(error));
    }
  };
  const scheduleCacheRefresh = () => {
    if (cleaned || isHidden() || cacheRefreshTimer !== undefined) return;
    if (typeof prefWindow.setTimeout === "function") {
      cacheRefreshTimer = prefWindow.setTimeout(() => {
        cacheRefreshTimer = undefined;
        if (!cleaned && !isHidden()) refreshCacheInfo();
      }, 200);
    } else {
      refreshCacheInfo();
    }
  };
  if (typeof api.subscribeCacheChanges === "function") {
    listeners.push(api.subscribeCacheChanges(scheduleCacheRefresh));
  }
  const sync = () => {
    if (cleaned || isHidden()) {
      stopPolling();
      return;
    }
    setText(
      root,
      "ccf-init-selected-items-option",
      getInitializationScopeLabel(getSelectedCount(api, prefWindow)),
    );
    const { busy, status } = renderProgress(root, api);
    const wasRunning = lastStatus === "running" || lastStatus === "cancelling";
    const justFinished =
      wasRunning && (status === "completed" || status === "cancelled" || status === "error");
    lastStatus = status;
    if (justFinished) refreshCacheInfo();
    const interval = busy ? PROGRESS_POLL_INTERVAL : IDLE_POLL_INTERVAL;
    if (tickInterval !== interval) {
      stopPolling();
      timer = prefWindow.setInterval(sync, interval);
      tickInterval = interval;
    }
  };
  const show = () => {
    if (cleaned || isHidden()) return;
    if (!opened) {
      opened = true;
      applyLastConfiguration(root, api, prefWindow);
    }
    try {
      renderSettings(root, api.getPluginSettings());
    } catch (error) {
      log("Could not load CCF/CAS plugin settings", error);
    }
    refreshCacheInfo();
    sync();
  };

  const start = () => {
    const initializationConfig = readInitializationConfig(root);
    if (!initializationConfig) {
      setText(root, "ccf-init-validation", "请选择处理范围，并至少勾选一个识别项目。");
      return;
    }
    if (
      initializationConfig.scope === "selected-items" &&
      getSelectedCount(api, prefWindow) === 0
    ) {
      setText(root, "ccf-init-validation", "主窗口未选中普通条目。");
      return;
    }
    setText(root, "ccf-init-validation", "");
    void api.startInitialization(initializationConfig, prefWindow).then(
      () => {
        if (cleaned) return;
        refreshCacheInfo();
        sync();
      },
      (error) => {
        if (cleaned) return;
        setText(root, "ccf-init-validation", formatError(error));
        refreshCacheInfo();
        sync();
      },
    );
    sync();
  };

  listen(getControl(root, "ccf-init-start"), "click", start);
  listen(getControl(root, "ccf-init-cancel"), "click", () => {
    api.cancelInitialization();
    sync();
  });
  for (const [key, id] of Object.entries(SETTING_CONTROLS)) {
    listen(getControl(root, id), "change", () => {
      try {
        api.updatePluginSettings({ [key]: getChecked(root, id) });
      } catch (error) {
        log("Could not save CCF/CAS plugin settings", error);
        show();
      }
    });
  }
  for (const entry of NON_MAIN_MODE_RADIOS) {
    listen(getControl(root, entry.id), "change", () => {
      if (!getChecked(root, entry.id)) return;
      try {
        const updated = api.updatePluginSettings({ nonMainDisplayMode: entry.mode });
        renderSettings(root, updated);
      } catch (error) {
        log("Could not save non-main display mode", error);
        show();
      }
    });
  }
  for (const entry of CUSTOM_POLICY_SELECTS) {
    listen(getControl(root, entry.id), "change", () => {
      const value = getControlValue(root, entry.id);
      if (!value) return;
      try {
        api.updatePluginSettings({
          customTrackPolicies: {
            ...api.getPluginSettings().customTrackPolicies,
            [entry.key]: value as CustomTrackPolicies[keyof CustomTrackPolicies],
          },
        });
      } catch (error) {
        log("Could not save custom track policy", error);
        show();
      }
    });
  }
  listen(getControl(root, "ccf-cache-refresh"), "click", () => {
    setText(root, "ccf-cache-action-status", "");
    refreshCacheInfo();
  });
  listen(getControl(root, "ccf-cache-clear-auto"), "click", () => {
    try {
      const { ccfCleared, casCleared } = api.clearAutoCaches();
      setText(root, "ccf-cache-action-status", `已清理 CCF ${ccfCleared} 条、CAS ${casCleared} 条。`);
      refreshCacheInfo();
    } catch (error) {
      setText(root, "ccf-cache-action-status", formatError(error));
    }
  });

  const WindowMutationObserver = (prefWindow as Window & typeof globalThis).MutationObserver;
  const observer = pane && WindowMutationObserver ? new WindowMutationObserver(() => {
    if (isHidden()) stopPolling();
  }) : undefined;
  if (pane) observer?.observe(pane, { attributes: true, attributeFilter: ["hidden"] });
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    stopPolling();
    stopCacheRefreshTimer();
    observer?.disconnect();
    for (const remove of listeners) remove();
    if (cleanupByWindow.get(prefWindow) === cleanup) cleanupByWindow.delete(prefWindow);
  };
  const onShowing: EventListener = (event) => {
    if (event.target === event.currentTarget) show();
  };
  listen(root, "showing", onShowing);
  listen(pane, "showing", onShowing);
  listen(root, "unload", cleanup);
  listen(prefWindow, "unload", cleanup);
  cleanupByWindow.set(prefWindow, cleanup);
  show();

  return cleanup;
}
