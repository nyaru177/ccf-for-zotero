import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
  invalidateItemRows,
  refreshItemsViewAndMaintainSelection,
  softRefreshItemsView,
} from "../src/modules/viewRefresh";

function withZoteroItemsView(itemsView: any, callback: () => void) {
  const originalZotero = (globalThis as any).Zotero;
  const originalZtoolkit = (globalThis as any).ztoolkit;
  (globalThis as any).Zotero = {
    getActiveZoteroPane() {
      return { itemsView };
    },
  };
  (globalThis as any).ztoolkit = { log() {} };
  try {
    callback();
  } finally {
    (globalThis as any).Zotero = originalZotero;
    (globalThis as any).ztoolkit = originalZtoolkit;
  }
}

function mockWindows(t: TestContext, windows: unknown[], active: unknown) {
  const globals = globalThis as any;
  const originalZotero = globals.Zotero;
  const originalZtoolkit = globals.ztoolkit;
  const trigger = t.mock.fn();
  const log = t.mock.fn();
  globals.Zotero = {
    getMainWindows: () => windows,
    getActiveZoteroPane: () => active,
    Notifier: { trigger },
  };
  globals.ztoolkit = { log };
  t.after(() => {
    globals.Zotero = originalZotero;
    globals.ztoolkit = originalZtoolkit;
  });
  return { trigger, log };
}

describe("Zotero item view refresh helpers", () => {
  it("clears Zotero 10 row data before repainting specific rows or the full tree", () => {
    const calls: unknown[] = [];
    const itemsView = {
      invalidateRowCache(ids: number[] | true) {
        calls.push(["cache", ids]);
      },
      getRowIndexByID: () => 2,
      tree: {
        invalidateRow: (index: number) => calls.push(["row", index]),
        invalidate: () => calls.push(["tree"]),
      },
    };

    withZoteroItemsView(itemsView, () => {
      assert.equal(softRefreshItemsView([42, "42"]), true);
      assert.equal(softRefreshItemsView(), true);
      assert.deepEqual(calls, [
        ["cache", [42]],
        ["row", 2],
        ["cache", true],
        ["tree"],
      ]);
    });
  });

  it("invalidates specific rows for small target sets", () => {
    const invalidatedRows: number[] = [];
    const itemsView = {
      getRowIndexByID(id: string | number) {
        return String(id) === "42" ? 3 : false;
      },
      tree: {
        invalidateRow(rowIndex: number) {
          invalidatedRows.push(rowIndex);
        },
      },
    };

    withZoteroItemsView(itemsView, () => {
      assert.equal(invalidateItemRows([42]), true);
      assert.deepEqual(invalidatedRows, [3]);
    });
  });

  it("uses visible-row invalidation for large target sets", () => {
    const invalidatedRows: number[] = [];
    let directLookups = 0;
    const targets = Array.from({ length: 500 }, (_, index) => index + 1);
    const visibleRows = [{ id: 101 }, { id: 250 }, { id: 999 }];
    const itemsView = {
      getRow(index: number) {
        return visibleRows[index];
      },
      getRowIndexByID() {
        directLookups += 1;
        return false;
      },
      tree: {
        getFirstVisibleRow() {
          return 0;
        },
        getLastVisibleRow() {
          return visibleRows.length - 1;
        },
        invalidateRow(rowIndex: number) {
          invalidatedRows.push(rowIndex);
        },
        invalidate() {
          throw new Error("visible rows should be enough");
        },
      },
    };

    withZoteroItemsView(itemsView, () => {
      assert.equal(softRefreshItemsView(targets), true);
      assert.deepEqual(invalidatedRows, [0, 1]);
      assert.equal(directLookups, 0);
    });
  });

  it("keeps full refresh as an explicit empty-target fallback", () => {
    let refreshCalls = 0;
    const itemsView = {
      refreshAndMaintainSelection() {
        refreshCalls += 1;
      },
      tree: {
        invalidate() {
          throw new Error("should prefer refreshAndMaintainSelection");
        },
      },
    };

    withZoteroItemsView(itemsView, () => {
      assert.equal(refreshItemsViewAndMaintainSelection(), true);
      assert.equal(refreshCalls, 1);
    });
  });

  it("refreshes each open main window pane and the active pane once", (t) => {
    const calls: unknown[] = [];
    function makePane(name: string, rowIndex: number) {
      return {
        itemsView: {
          invalidateRowCache: (ids: number[] | true) => calls.push([name, "cache", ids]),
          getRowIndexByID: (id: string | number) => String(id) === "42" ? rowIndex : false,
          tree: {
            invalidateRow: (index: number) => calls.push([name, "row", index]),
            invalidate: () => calls.push([name, "tree"]),
          },
        },
      };
    }
    const main = makePane("main", 2);
    const local = makePane("local", 4);
    const active = makePane("active", 6);
    const windows = [
      { ZoteroPane: main, ZoteroPane_Local: makePane("shadowed", 9) },
      { ZoteroPane_Local: local },
      { ZoteroPane: main },
      { ZoteroPane_Local: active },
      { closed: true, ZoteroPane: makePane("closed", 8) },
    ];
    const { trigger } = mockWindows(t, windows, active);

    assert.equal(softRefreshItemsView([42]), true);
    assert.equal(softRefreshItemsView(), true);
    assert.deepEqual(calls, [
      ["main", "cache", [42]], ["main", "row", 2],
      ["local", "cache", [42]], ["local", "row", 4],
      ["active", "cache", [42]], ["active", "row", 6],
      ["main", "cache", true], ["main", "tree"],
      ["local", "cache", true], ["local", "tree"],
      ["active", "cache", true], ["active", "tree"],
    ]);
    assert.equal(trigger.mock.callCount(), 0);
  });

  it("limits an explicit window refresh to that pane", (t) => {
    const local = t.mock.fn();
    const other = t.mock.fn();
    const win = { ZoteroPane_Local: { itemsView: { tree: { invalidate: local } } } };
    const active = { itemsView: { tree: { invalidate: other } } };
    mockWindows(t, [win, { ZoteroPane: active }], active);
    assert.equal(softRefreshItemsView([], win as unknown as Window), true);
    assert.equal(local.mock.callCount(), 1);
    assert.equal(other.mock.callCount(), 0);
  });

  it("re-sorts CCF and CAS after repaint and logs a rejected sort", async (t) => {
    const calls: unknown[] = [];
    const rejected = new Error("sort rejected");
    const itemsView = {
      _sortedColumn: { dataKey: "ccfForZoteroRank" },
      getRowIndexByID: (id: string | number) => String(id) === "42" ? 2 : false,
      invalidateRowCache: (ids: number[] | true) => calls.push(["cache", ids]),
      tree: {
        invalidateRow: (row: number) => calls.push(["row", row]),
        invalidate: () => calls.push(["tree"]),
      },
      sort(ids?: number[]) {
        calls.push(["sort", ids]);
        return Promise.reject(rejected);
      },
    };
    const { log, trigger } = mockWindows(t, [], { itemsView });
    assert.equal(softRefreshItemsView([42, "42", "not-an-id", 0]), true);
    itemsView._sortedColumn.dataKey = "ccf-for-zotero-nyaru177-ccfForZoteroCAS";
    assert.equal(softRefreshItemsView(), true);
    itemsView._sortedColumn.dataKey = "ccfForZoteroCAS:ccf-for-zotero";
    assert.equal(softRefreshItemsView([42]), true);
    itemsView._sortedColumn.dataKey = "date";
    assert.equal(softRefreshItemsView([42]), true);
    itemsView._sortedColumn.dataKey = "ccfForZoteroCAS";
    assert.equal(softRefreshItemsView([169]), false);

    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [
      ["cache", [42]], ["row", 2], ["sort", [42]],
      ["cache", true], ["tree"], ["sort", undefined],
      ["cache", [42]], ["row", 2], ["sort", [42]],
      ["cache", [42]], ["row", 2], ["cache", [169]],
    ]);
    assert.equal(log.mock.callCount(), 3);
    for (const call of log.mock.calls) {
      assert.match(String(call.arguments[0]), /via sort/);
      assert.equal(call.arguments[1], rejected);
    }
    assert.equal(trigger.mock.callCount(), 0);
  });

  it("waits for a selection-preserving refresh before requesting a ranking sort", async (t) => {
    const calls: unknown[] = [];
    let finish!: () => void;
    const repaint = new Promise<void>((resolve) => { finish = resolve; });
    mockWindows(t, [], { itemsView: {
      _sortedColumn: { dataKey: "ccfForZoteroCAS" },
      invalidateRowCache: () => calls.push("cache"),
      refreshAndMaintainSelection: () => {
        calls.push("refresh");
        return repaint;
      },
      sort: (ids?: number[]) => calls.push(["sort", ids]),
    } });
    assert.equal(refreshItemsViewAndMaintainSelection(), true);
    assert.deepEqual(calls, ["cache", "refresh"]);
    finish();
    await repaint;
    assert.deepEqual(calls, ["cache", "refresh", ["sort", undefined]]);
  });
});
