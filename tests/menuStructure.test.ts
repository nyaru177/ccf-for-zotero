import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import hooks from "../src/hooks";
import "../src/modules/casCatalogData";
import { shutdownBackgroundWarmup, startBackgroundWarmup } from "../src/modules/backgroundWarmup";
import { ensureCASCatalog, getCASCatalogVersion } from "../src/modules/casCatalog";
import {
  getCASColumnDisplayState,
  refreshCASItem,
} from "../src/modules/casService";
import {
  clearCASStorageMemoryCache,
  getStoredCASState,
  ignoreCASItems,
  saveCASMatchResult,
  saveManualCASMatches,
} from "../src/modules/casStorage";
import { tryStartClassification } from "../src/modules/classificationTask";
import { startInitialization } from "../src/modules/initialization";
import { getVenueCount } from "../src/modules/matcher";
import {
  registerRightClickMenu,
  registerToolsMenu,
  unregisterMenus,
} from "../src/modules/menu";
import { refreshItemRank } from "../src/modules/rankService";
import {
  clearStorageMemoryCache,
  getStoredState,
  ignoreItems,
  saveMatchResult,
} from "../src/modules/storage";

class MenuElement extends EventTarget {
  readonly attributes = new Map<string, string>();
  readonly children: MenuElement[] = [];
  parent?: MenuElement;

  constructor(readonly tag: string) {
    super();
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  appendChild(element: MenuElement) {
    this.children.push(element);
    element.parent = this;
  }

  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }

  child(label: string): MenuElement {
    const element = this.children.find((child) => child.label === label);
    assert.ok(element, label);
    return element;
  }

  get label() {
    return this.attributes.get("label") || this.tag;
  }

  get disabled() {
    return this.attributes.get("disabled") === "true";
  }

  descendants(): MenuElement[] {
    return [this, ...this.children.flatMap((child) => child.descendants())];
  }

  show() {
    this.dispatchEvent(new Event("popupshowing", { bubbles: true }));
  }

  command() {
    this.dispatchEvent(new Event("command"));
  }
}

function makeItem(
  id: number,
  fields: Record<string, string>,
  itemType = "journalArticle",
  parentID?: number,
) {
  return {
    libraryID: 1,
    id,
    itemType,
    parentID,
    isRegularItem: () => itemType !== "attachment",
    getField: (field: string) => fields[field] || "",
  } as unknown as Zotero.Item;
}

function makeWindow(t: TestContext, selection: Zotero.Item[] = [], localPane = false) {
  const itemMenu = new MenuElement("menupopup");
  itemMenu.setAttribute("id", "zotero-itemmenu");
  const toolsMenu = new MenuElement("menupopup");
  toolsMenu.setAttribute("id", "menu_ToolsPopup");
  const selectID = (id: string) => [itemMenu, toolsMenu]
    .flatMap((root) => root.descendants())
    .filter((element) => element.attributes.get("id") === id);
  const created = t.mock.fn((tag: string) => new MenuElement(tag));
  const invalidateRowCache = t.mock.fn((_ids: number[]) => {});
  const pane = {
    getSelectedItems: () => selection,
    itemsView: {
      getRowIndexByID: (id: number | string) => Number(id),
      invalidateRowCache,
      tree: { invalidateRow: t.mock.fn() },
    },
  };
  const alert = t.mock.fn((_message: string) => {});
  const win = {
    [localPane ? "ZoteroPane_Local" : "ZoteroPane"]: pane,
    document: {
      getElementById: (id: string) => selectID(id)[0] || null,
      querySelectorAll: (selector: string) => selectID(selector.slice(1)),
      createXULElement: created,
    },
    alert,
  } as unknown as _ZoteroTypes.MainWindow;
  return { win, itemMenu, toolsMenu, invalidateRowCache, pane, alert, created };
}

function setup(t: TestContext, activePane?: ReturnType<typeof makeWindow>["pane"]) {
  const prefs = new Map<string, string | boolean>();
  prefs.set("extensions.ccf-for-zotero.startupWarmupEnabled", false);
  const write = t.mock.fn((key: string, value: string) => prefs.set(key, value));
  type ProgressLine = { text: string; progress?: number; type?: string };
  const progress: Array<{ title: string; win: Window; lines: ProgressLine[] }> = [];
  const onProgress = t.mock.fn((_line: ProgressLine) => {});
  const toolkit = {
    log: t.mock.fn(),
    unregisterAll: t.mock.fn(),
    ProgressWindow: class {
      readonly lines: ProgressLine[] = [];
      constructor(title: string, { window: win }: { window: Window }) {
        progress.push({ title, win, lines: this.lines });
      }
      createLine(line: ProgressLine) {
        this.lines.push(line);
        return this;
      }
      show() { return this; }
      changeLine(line: ProgressLine) {
        this.lines.push(line);
        onProgress(line);
      }
      startCloseTimer() {}
    },
  };
  const globals = globalThis as any;
  const saved = { Zotero: globals.Zotero, ztoolkit: globals.ztoolkit, addon: globals.addon };
  globals.ztoolkit = toolkit;
  globals.addon = { data: { alive: true, ztoolkit: toolkit, config: { addonInstance: "CCFForZotero" } } };
  const zotero = {
    Prefs: { get: (key: string) => prefs.get(key), set: write },
    getActiveZoteroPane: () => activePane,
  };
  globals.Zotero = zotero;
  clearStorageMemoryCache();
  clearCASStorageMemoryCache();
  t.after(() => {
    clearStorageMemoryCache();
    clearCASStorageMemoryCache();
    Object.assign(globals, saved);
  });
  return { prefs, write, progress, onProgress, toolkit, zotero };
}

function pluginPopup(menu: MenuElement) {
  return menu.child("CCF/CAS 分级助手").children[0];
}

const ccfPopup = (popup: MenuElement) => popup.child("CCF 分级").children[0];
const casPopup = (popup: MenuElement) => popup.child("CAS 中科院分区").children[0];
const taskPopup = (popup: MenuElement) => popup.child("后台任务控制").children[0];
const refreshBoth = "刷新所选条目的 CCF 和 CAS";
const refreshPending = "只刷新待确认（Unknown / None）";
const version = getCASCatalogVersion();

describe("CCF/CAS menu", () => {
  it("puts combined refreshes first in both menus and keeps task controls at the bottom", (t) => {
    const { win, itemMenu, toolsMenu } = makeWindow(t);
    registerRightClickMenu(win);
    registerToolsMenu(win);
    for (const menu of [itemMenu, toolsMenu]) {
      const root = menu.child("CCF/CAS 分级助手");
      assert.equal(root.attributes.get("class"), "menu-iconic");
      assert.equal(root.attributes.get("image"), "chrome://ccf-for-zotero/content/icons/ccf-cas-48.png");
      const popup = pluginPopup(menu);
      assert.deepEqual(popup.children.map(({ label }) => label), [
        refreshBoth, refreshPending, "menuseparator", "CCF 分级", "CAS 中科院分区",
        "menuseparator", "打开 CCF/CAS 设置...", "后台任务控制",
      ]);
      for (const [ranking, submenu, manual, secondManual] of [
        ["CCF", ccfPopup(popup), "搜索会议/期刊并设置...", "按分类浏览手动设置..."],
        ["CAS", casPopup(popup), "搜索期刊并手动设置...", "手动标记为 CAS None"],
      ] as const) {
        assert.deepEqual(submenu.children.map(({ label }) => label), [
          "刷新所选条目",
          `只刷新 Unknown / ${ranking} None`,
          "强制重新识别自动结果（保留手动）",
          "取消当前刷新",
          "menuseparator",
          "显示识别诊断",
          manual,
          secondManual,
          "menuseparator",
          "忽略所选条目",
          "恢复自动匹配（移除手动与忽略）",
        ]);
      }
    }
  });

  it("replaces stale menus on registration and removes only the requested window's nodes", (t) => {
    const first = makeWindow(t);
    const second = makeWindow(t);
    for (const { win } of [first, second]) {
      registerRightClickMenu(win);
      registerToolsMenu(win);
    }
    const originalItem = first.itemMenu.children[0];
    const originalTools = first.toolsMenu.children[0];
    for (const [parent, existing] of [[first.itemMenu, originalItem], [first.toolsMenu, originalTools]]) {
      const duplicate = new MenuElement("menu");
      duplicate.setAttribute("id", existing.attributes.get("id")!);
      parent.appendChild(duplicate);
    }
    registerRightClickMenu(first.win);
    registerToolsMenu(first.win);
    assert.equal(first.itemMenu.children.length, 1);
    assert.equal(first.toolsMenu.children.length, 1);
    assert.equal(originalItem.parent, undefined);
    assert.equal(originalTools.parent, undefined);
    unregisterMenus(first.win);
    unregisterMenus(first.win);
    assert.deepEqual(first.itemMenu.children, []);
    assert.deepEqual(first.toolsMenu.children, []);
    assert.equal(second.itemMenu.children.length, 1);
    assert.equal(second.toolsMenu.children.length, 1);
  });

  it("builds the category browse tree only the first time each popup opens", (t) => {
    const { win, itemMenu, toolsMenu, created } = makeWindow(t);
    registerRightClickMenu(win);
    registerToolsMenu(win);
    assert.ok(created.mock.callCount() < 100);
    const browse = (menu: MenuElement) =>
      ccfPopup(pluginPopup(menu)).child("按分类浏览手动设置...").children[0];
    const itemBrowse = browse(itemMenu);
    const toolsBrowse = browse(toolsMenu);
    assert.equal(itemBrowse.children.length, 0);
    assert.equal(toolsBrowse.children.length, 0);
    itemBrowse.show();
    assert.equal(itemBrowse.descendants().filter((item) => item.tag === "menuitem").length, getVenueCount());
    const calls = created.mock.callCount();
    itemBrowse.show();
    assert.equal(created.mock.callCount(), calls);
    assert.equal(toolsBrowse.children.length, 0);
    toolsBrowse.show();
    assert.equal(toolsBrowse.descendants().filter((item) => item.tag === "menuitem").length, getVenueCount());
  });

  it("refreshes both rankings for the triggering window and repaints its rows once", async (t) => {
    const elsewhere = makeItem(1, { publicationTitle: "Nature" });
    const journal = makeItem(2, { publicationTitle: "Information Processing & Management" });
    const conference = makeItem(3, { proceedingsTitle: "ICML" }, "conferencePaper");
    const ignored = makeItem(4, { publicationTitle: "Scientific Reports" });
    const attachment = makeItem(5, {}, "attachment");
    const child = makeItem(6, {}, "journalArticle", 2);
    const active = makeWindow(t, [elsewhere]);
    const target = makeWindow(t, [journal, conference, ignored, attachment, child], true);
    const env = setup(t, active.pane);
    ignoreItems([ignored]);
    saveManualCASMatches([ignored], {
      status: "not-listed", source: "manual", venueText: "Manual CAS None",
    }, version);
    registerRightClickMenu(target.win);
    pluginPopup(target.itemMenu).child(refreshBoth).command();
    await setImmediate();

    assert.equal(getStoredState(journal)?.abbr, "IPM");
    assert.equal(getStoredCASState(journal, version)?.journalKey, "information-processing-and-management");
    assert.equal(getStoredState(conference)?.abbr, "ICML");
    assert.equal(getStoredCASState(conference, version)?.status, "not-applicable");
    assert.equal(getStoredState(ignored)?.status, "ignored");
    assert.equal(getStoredCASState(ignored, version)?.venueText, "Manual CAS None");
    for (const item of [elsewhere, attachment, child]) {
      assert.equal(getStoredState(item), undefined);
      assert.equal(getStoredCASState(item, version), undefined);
    }
    assert.deepEqual(target.invalidateRowCache.mock.calls.map((call) => call.arguments), [[[2, 3]]]);
    assert.equal(active.invalidateRowCache.mock.callCount(), 0);
    assert.equal(env.progress.length, 1);
    assert.equal(env.progress[0].win, target.win);
    assert.equal(env.progress[0].title, "CCF/CAS 分级刷新");
    assert.match(env.progress[0].lines.at(-1)?.text || "", /CCF 更新 2 条.*跳过手动设置或忽略 1 条.*CAS 更新 2 条.*N\/A 1/);
    assert.equal(target.alert.mock.callCount(), 0);
  });

  it("refreshes pending CCF and CAS independently and leaves CAS-inapplicable items alone", async (t) => {
    const fields = { publicationTitle: "Information Processing & Management" };
    const ccfReady = makeItem(10, fields);
    const casReady = makeItem(11, fields);
    const bothPending = makeItem(12, fields);
    const conference = makeItem(13, { proceedingsTitle: "ACL" }, "conferencePaper");
    const target = makeWindow(t, [ccfReady, casReady, bothPending, conference]);
    setup(t);
    await ensureCASCatalog();
    refreshItemRank(ccfReady);
    refreshCASItem(casReady);
    saveMatchResult(bothPending, { status: "none", source: "auto" });
    saveCASMatchResult(bothPending, { status: "not-listed", source: "auto" }, version);
    const ccfBefore = getStoredState(ccfReady);
    const casBefore = getStoredCASState(casReady, version);
    registerToolsMenu(target.win);
    pluginPopup(target.toolsMenu).child(refreshPending).command();
    await setImmediate();

    assert.equal(getStoredState(ccfReady), ccfBefore);
    assert.equal(getStoredCASState(casReady, version), casBefore);
    assert.equal(getStoredState(casReady)?.abbr, "IPM");
    assert.equal(getStoredCASState(ccfReady, version)?.status, "matched");
    assert.equal(getStoredState(bothPending)?.status, "matched");
    assert.equal(getStoredCASState(bothPending, version)?.status, "matched");
    assert.equal(getStoredState(conference)?.abbr, "ACL");
    assert.equal(getStoredCASState(conference, version), undefined);
    assert.equal(getCASColumnDisplayState(conference).status, "not-applicable");
  });

  it("disables CAS manual actions for nonjournals and marks only journals in a mixed selection", (t) => {
    const conference = makeItem(20, { conferenceName: "ACL" }, "conferencePaper");
    const preprint = makeItem(21, { publicationTitle: "arXiv" });
    const journal = makeItem(22, { publicationTitle: "Scientific Reports" });
    const selection = [conference, preprint];
    const target = makeWindow(t, selection);
    setup(t);
    registerRightClickMenu(target.win);
    const cas = casPopup(pluginPopup(target.itemMenu));
    cas.show();
    assert.equal(cas.child("搜索期刊并手动设置...").disabled, true);
    const markNone = cas.child("手动标记为 CAS None");
    assert.equal(markNone.disabled, true);
    markNone.command();
    cas.child("搜索期刊并手动设置...").command();
    assert.equal(target.alert.mock.callCount(), 2);
    assert.equal(target.alert.mock.calls[0].arguments[0], "CAS 中科院分区仅适用于期刊条目。");

    selection.push(journal);
    cas.show();
    assert.equal(cas.child("搜索期刊并手动设置...").disabled, false);
    assert.equal(markNone.disabled, false);
    markNone.command();
    assert.equal(getStoredCASState(conference, version), undefined);
    assert.equal(getStoredCASState(preprint, version), undefined);
    assert.equal(getStoredCASState(journal, version)?.status, "not-listed");
    assert.equal(getStoredCASState(journal, version)?.source, "manual");
  });

  it("blocks conflicting mutations during a classification task and reports protected refreshes accurately", async (t) => {
    const item = makeItem(30, { publicationTitle: "Information Processing & Management" });
    const target = makeWindow(t, [item]);
    const env = setup(t);
    ignoreItems([item]);
    ignoreCASItems([item]);
    registerRightClickMenu(target.win);
    const popup = pluginPopup(target.itemMenu);
    const ccf = ccfPopup(popup);
    const cas = casPopup(popup);
    const refresh = popup.child(refreshBoth);
    const release = tryStartClassification();
    assert.ok(release);
    try {
      for (const menu of [popup, ccf, cas, taskPopup(popup)]) menu.show();
      assert.equal(refresh.disabled, true);
      assert.equal(popup.child(refreshPending).disabled, true);
      for (const submenu of [ccf, cas]) {
        for (const label of [
          "刷新所选条目",
          "强制重新识别自动结果（保留手动）",
          "恢复自动匹配（移除手动与忽略）",
          "取消当前刷新",
        ]) {
          assert.equal(submenu.child(label).disabled, true);
        }
      }
      assert.equal(taskPopup(popup).child("取消当前刷新").disabled, true);
      const writes = env.write.mock.callCount();
      cas.child("恢复自动匹配（移除手动与忽略）").command();
      assert.equal(env.write.mock.callCount(), writes);
      assert.match(target.alert.mock.calls.at(-1)?.arguments[0] || "", /已有识别任务/);
    } finally {
      release();
    }

    popup.show();
    assert.equal(refresh.disabled, false);
    refresh.command();
    await setImmediate();
    assert.match(env.progress[0].lines.at(-1)?.text || "", /CCF 更新 0 条.*跳过手动设置或忽略 1 条.*CAS 更新 0 条.*跳过手动设置或忽略 1 条/);
    assert.equal(target.invalidateRowCache.mock.callCount(), 0);
    assert.equal(getStoredState(item)?.status, "ignored");
    assert.equal(getStoredCASState(item, version)?.status, "ignored");

    // Force-reclassify auto action must preserve manual & ignored entries.
    ccf.child("强制重新识别自动结果（保留手动）").command();
    await setImmediate();
    cas.child("强制重新识别自动结果（保留手动）").command();
    await setImmediate();
    assert.equal(getStoredState(item)?.status, "ignored");
    assert.equal(getStoredCASState(item, version)?.status, "ignored");

    cas.child("恢复自动匹配（移除手动与忽略）").command();
    await setImmediate();
    ccf.child("恢复自动匹配（移除手动与忽略）").command();
    await setImmediate();
    assert.equal(getStoredCASState(item, version)?.source, "auto");
    assert.equal(getStoredState(item)?.source, "auto");
    assert.equal(target.invalidateRowCache.mock.callCount(), 2);
  });

  it("cancels a combined refresh from another window and saves only completed work", async (t) => {
    const first = makeItem(40, { proceedingsTitle: "ICML" }, "conferencePaper");
    const second = makeItem(41, { proceedingsTitle: "ACL" }, "conferencePaper");
    const origin = makeWindow(t, [first, second]);
    const control = makeWindow(t);
    const env = setup(t);
    registerRightClickMenu(origin.win);
    registerToolsMenu(control.win);
    const popup = pluginPopup(control.toolsMenu);
    const cancel = taskPopup(popup).child("取消当前刷新");
    env.onProgress.mock.mockImplementation((line) => {
      if (!line.text.startsWith("CCF 正在刷新 1/2")) return;
      popup.show();
      taskPopup(popup).show();
      assert.equal(cancel.disabled, false);
      assert.equal(taskPopup(popup).child("取消初始化").disabled, true);
      assert.equal(taskPopup(popup).child("取消后台准备").disabled, true);
      cancel.command();
    });
    pluginPopup(origin.itemMenu).child(refreshBoth).command();
    await setImmediate();

    assert.match(env.progress[0].lines.at(-1)?.text || "", /已取消。CCF 更新 1 条/);
    assert.equal(getStoredState(first)?.abbr, "ICML");
    assert.equal(getStoredState(second), undefined);
    assert.equal(getStoredCASState(first, version), undefined);
    assert.deepEqual(origin.invalidateRowCache.mock.calls.map((call) => call.arguments), [[[40]]]);
    assert.equal(control.invalidateRowCache.mock.callCount(), 0);
  });

  it("enables only initialization cancellation while an initialization is running", async (t) => {
    const target = makeWindow(t);
    const env = setup(t);
    const items = Promise.withResolvers<Zotero.Item[]>();
    Object.assign(env.zotero, {
      Libraries: { userLibraryID: 1 },
      Items: { getAll: () => items.promise },
    });
    registerToolsMenu(target.win);
    const popup = pluginPopup(target.toolsMenu);
    const tasks = taskPopup(popup);
    const initialized = startInitialization({
      scope: "user-library", mode: "incremental", includeCCF: true, includeCAS: false,
    }, target.win);
    try {
      popup.show();
      tasks.show();
      assert.equal(popup.child(refreshBoth).disabled, true);
      assert.equal(tasks.child("取消初始化").disabled, false);
      assert.equal(tasks.child("取消当前刷新").disabled, true);
      assert.equal(tasks.child("取消后台准备").disabled, true);
      tasks.child("取消初始化").command();
    } finally {
      items.resolve([]);
      await initialized;
    }
  });

  it("enables only background cancellation while the startup warm-up is running", async (t) => {
    const item = makeItem(50, { proceedingsTitle: "ACL" }, "conferencePaper");
    const target = makeWindow(t, [item]);
    const env = setup(t, target.pane);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    env.prefs.set("extensions.ccf-for-zotero.startupWarmupEnabled", true);
    registerToolsMenu(target.win);
    const popup = pluginPopup(target.toolsMenu);
    const tasks = taskPopup(popup);
    try {
      startBackgroundWarmup(target.win);
      t.mock.timers.tick(350);
      await setImmediate();
      popup.show();
      tasks.show();
      assert.equal(popup.child(refreshBoth).disabled, true);
      assert.equal(tasks.child("取消后台准备").disabled, false);
      assert.equal(tasks.child("取消初始化").disabled, true);
      assert.equal(tasks.child("取消当前刷新").disabled, true);
      tasks.child("取消后台准备").command();
      t.mock.timers.tick(1);
      await setImmediate();
      popup.show();
      assert.equal(popup.child(refreshBoth).disabled, false);
    } finally {
      shutdownBackgroundWarmup();
    }
  });

  it("keeps the toolkit on secondary window unload and unregisters the actual column keys on shutdown", async (t) => {
    const first = makeWindow(t);
    const second = makeWindow(t);
    const env = setup(t);
    const unregisterColumns = t.mock.fn(async (key: string) => {
      if (key === "test-prefixed-ccfForZoteroRank") throw new Error("already removed");
      return true;
    });
    Object.assign(env.zotero, {
      getMainWindows: () => [first.win, second.win],
      ItemTreeManager: {
        registerColumns: async ({ dataKey }: { dataKey: string }) => `test-prefixed-${dataKey}`,
        unregisterColumns,
      },
      PreferencePanes: { register: () => "test-pane", unregister() {} },
      Notifier: { registerObserver: () => "test-observer", unregisterObserver() {} },
    });
    try {
      await hooks.onStartup();
      await hooks.onMainWindowUnload(second.win);
      assert.equal((globalThis as any).addon.data.ztoolkit, env.toolkit);
      assert.equal(env.toolkit.unregisterAll.mock.callCount(), 0);
      assert.equal(unregisterColumns.mock.callCount(), 0);
      assert.equal(second.toolsMenu.children.length, 0);
      assert.equal(first.toolsMenu.children.length, 1);
      await hooks.onMainWindowLoad(second.win);
    } finally {
      await hooks.onShutdown();
    }

    assert.deepEqual(unregisterColumns.mock.calls.map((call) => call.arguments), [
      ["test-prefixed-ccfForZoteroRank"], ["test-prefixed-ccfForZoteroCAS"],
    ]);
    assert.equal(env.toolkit.unregisterAll.mock.callCount(), 1);
    for (const { itemMenu, toolsMenu } of [first, second]) {
      assert.equal(itemMenu.children.length, 0);
      assert.equal(toolsMenu.children.length, 0);
    }
  });
});
