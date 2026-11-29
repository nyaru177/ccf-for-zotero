import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import type { DialogData, TagElementProps } from "zotero-plugin-toolkit";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

class MockElement {
  id = "";
  className = "";
  title = "";
  value = "";
  disabled = false;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  parentElement?: MockElement;
  children: MockElement[] = [];
  private text = "";
  private listeners = new Map<string, Array<(event: MockEvent) => void>>();

  constructor(
    readonly ownerDocument: MockDocument,
    readonly tagName: string,
    readonly namespaceURI = XHTML_NS,
  ) {}

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this.text = value;
    for (const child of this.children) child.parentElement = undefined;
    this.children = [];
  }

  classList = {
    contains: (name: string) => this.className.split(" ").includes(name),
    add: (name: string) => this.classList.toggle(name, true),
    remove: (name: string) => this.classList.toggle(name, false),
    toggle: (name: string, enabled: boolean) => {
      const classes = new Set(this.className.split(" ").filter(Boolean));
      if (enabled) classes.add(name);
      else classes.delete(name);
      this.className = [...classes].join(" ");
    },
  };

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  appendChild(child: MockElement) {
    child.parentElement = this;
    this.children.push(child);
  }

  *descendants(): Generator<MockElement> {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }

  addEventListener(type: string, listener: (event: MockEvent) => void) {
    const listeners = this.listeners.get(type) ?? [];
    this.listeners.set(type, [...listeners, listener]);
  }

  dispatch(type: string, key?: string, repeat = false) {
    let prevented = false;
    const event = {
      key,
      repeat,
      target: this,
      preventDefault: () => { prevented = true; },
      stopPropagation() {},
    };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    return prevented;
  }

  focus() {
    this.ownerDocument.activeElement = this;
    this.dispatch("focus");
  }

  select() {}
}

interface MockEvent {
  key?: string;
  repeat: boolean;
  target: MockElement;
  preventDefault(): void;
  stopPropagation(): void;
}

class MockDocument {
  head = new MockElement(this, "head");
  body = new MockElement(this, "body");
  created: MockElement[] = [];
  activeElement?: MockElement;

  createElementNS(namespace: string, tagName: string) {
    const element = new MockElement(this, tagName, namespace);
    this.created.push(element);
    return element;
  }

  getElementById(id: string) {
    return [...this.body.descendants()].find((element) => element.id === id);
  }

  addEventListener() {}
}

class MockDialog {
  document = new MockDocument();
  data: DialogData = {};
  cell?: TagElementProps;
  closed = false;
  timers = new Map<number, { callback: () => void; delay: number }>();
  private nextTimer = 0;

  window = {
    document: this.document,
    close: () => {
      assert.equal(this.closed, false);
      this.closed = true;
      this.data.unloadCallback?.();
      this.data.unloadLock?.resolve();
    },
    setTimeout: (callback: () => void, delay: number) => {
      const id = ++this.nextTimer;
      this.timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id: number) => this.timers.delete(id),
  };

  constructor(private readonly onOpen: (dialog: MockDialog) => void) {}

  setDialogData(data: DialogData) {
    this.data = data;
    return this;
  }

  addCell(row: number, column: number, element: TagElementProps) {
    assert.deepEqual([row, column], [0, 0]);
    this.cell = element;
    return this;
  }

  addButton(_label: string, id: string, options?: { noClose?: boolean; callback?: () => void }) {
    const button = this.document.createElementNS(XHTML_NS, "button");
    button.id = id;
    button.addEventListener("click", () => {
      this.data._lastButtonId = id;
      options?.callback?.();
      if (!options?.noClose) this.window.close();
    });
    this.document.body.appendChild(button);
    return this;
  }

  open() {
    assert.ok(this.cell);
    const row = new MockElement(this.document, "hbox", "xul");
    const cell = new MockElement(this.document, "vbox", "xul");
    this.document.body.appendChild(row);
    row.appendChild(cell);
    const root = this.document.createElementNS(
      this.cell.namespace === "html" ? XHTML_NS : "xul",
      this.cell.tag!,
    );
    root.id = this.cell.id ?? "";
    root.className = this.cell.classList?.join(" ") ?? "";
    cell.appendChild(root);
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    this.data.unloadLock = { promise, resolve };
    this.data.loadCallback?.();
    this.onOpen(this);
    return this;
  }

  elements(className: string) {
    return [...this.document.body.descendants()].filter((element) =>
      element.classList.contains(className),
    );
  }

  runTimers() {
    for (const [id, { callback }] of this.timers) {
      this.timers.delete(id);
      callback();
    }
  }
}

async function openMockSelector<T>(
  t: TestContext,
  open: (win: Window, initialQuery: string) => Promise<T | undefined>,
  prefix: string,
  initialQuery: string,
) {
  const globals = globalThis as typeof globalThis & { ztoolkit?: typeof ztoolkit };
  const original = globals.ztoolkit;
  t.after(() => { globals.ztoolkit = original; });
  let onOpen!: (opened: MockDialog) => void;
  const opened = new Promise<MockDialog>((resolve) => { onOpen = resolve; });
  globals.ztoolkit = {
    Dialog: class extends MockDialog {
      constructor() { super(onOpen); }
    },
  } as unknown as typeof ztoolkit;
  const result = open({} as Window, initialQuery);
  const dialog = await Promise.race([opened, result.then(() => {
    throw new Error("Selector finished before opening its dialog");
  })]);
  const query = dialog.document.getElementById(`${prefix}-selector-query`);
  const apply = dialog.document.getElementById("apply");
  const [status] = dialog.elements(`${prefix}-dialog-status`);
  assert.ok(query && apply && status);
  return { dialog, result, query, apply, status, options: () => dialog.elements(`${prefix}-option`) };
}

export function testManualSelectorDialog<T>({
  prefix, open, missingQuery, broadQuery, exactQuery, exactTitle, title, filterCount,
}: {
  prefix: string;
  open: (win: Window, initialQuery: string) => Promise<T | undefined>;
  missingQuery: string;
  broadQuery: string;
  exactQuery: string;
  exactTitle: string;
  title: (value: T) => string;
  filterCount: number;
}) {
  it("uses an XHTML stylesheet and blocks application when no candidate matches", async (t) => {
    const { dialog, query, apply, options, result, status } = await openMockSelector(t, open, prefix, missingQuery);
    assert.equal(dialog.cell?.namespace, "html");
    assert.equal(dialog.cell?.properties?.innerHTML, undefined);
    assert.deepEqual(dialog.cell?.styles, {
      width: "100%", height: "100%", minWidth: "0", minHeight: "0",
      flex: "1 1 auto", display: "flex", overflow: "hidden",
    });
    const [style] = dialog.document.head.children;
    assert.equal(style.tagName, "style");
    assert.ok(dialog.document.created.every((element) => element.namespaceURI === XHTML_NS));
    assert.match(style.textContent, new RegExp(`\\.${prefix}-selector \\{[^}]*height: 100%`));
    assert.match(style.textContent, new RegExp(`\\.${prefix}-filter-row \\{[^}]*flex-wrap: wrap`));
    assert.match(style.textContent, new RegExp(`\\.${prefix}-result-list \\{[^}]*min-height: 120px[^}]*overflow: auto`));
    assert.doesNotMatch(style.textContent, /height: (520|540)px|font-weight: 650|<style>/);
    assert.equal(dialog.elements(`${prefix}-filter-trigger`).length, filterCount);
    assert.deepEqual(options(), []);
    assert.equal(apply.disabled, true);
    assert.equal(query.dispatch("keydown", "Enter"), true);
    apply.dispatch("click");
    assert.equal(dialog.closed, false);
    assert.match(status.textContent, /没有匹配.*无法应用/);
    dialog.window.close();
    assert.equal(await result, undefined);
  });

  it("requires confirmation for ambiguous results and applies the focused row", async (t) => {
    const { dialog, query, apply, options, result, status } = await openMockSelector(t, open, prefix, broadQuery);
    const [first, second, third] = options();
    assert.ok(third && first.title !== third.title);
    assert.equal(apply.disabled, true);
    query.dispatch("keydown", "Enter");
    assert.equal(dialog.closed, false);
    assert.equal(dialog.document.activeElement, first);
    assert.equal(first.classList.contains("selected"), true);
    assert.match(status.textContent, /再按 Enter/);
    first.dispatch("keydown", "Enter", true);
    assert.equal(dialog.closed, false);
    query.focus();
    query.dispatch("keydown", "ArrowDown");
    assert.equal(dialog.document.activeElement, first);
    first.dispatch("keydown", "ArrowDown");
    assert.equal(dialog.document.activeElement, second);
    assert.equal(second.classList.contains("selected"), true);
    second.dispatch("keydown", "ArrowUp");
    assert.equal(dialog.document.activeElement, first);
    assert.equal(first.classList.contains("selected"), true);

    third.focus();
    assert.equal(third.classList.contains("selected"), true);
    third.dispatch("keydown", "Enter");
    assert.equal(dialog.closed, true);
    assert.equal(title((await result)!), third.title);
  });

  it("flushes the latest input before Enter and cancels timers on filters and unload", async (t) => {
    const { dialog, query, apply, options, result, status } = await openMockSelector(t, open, prefix, exactQuery);
    assert.equal(options()[0].title, exactTitle);
    assert.equal(apply.disabled, false);
    query.value = broadQuery;
    query.dispatch("input");
    query.value = missingQuery;
    query.dispatch("input");
    assert.deepEqual([...dialog.timers.values()].map((timer) => timer.delay), [120]);
    assert.equal(options()[0].title, exactTitle);
    query.dispatch("keydown", "Enter");
    assert.equal(dialog.closed, false);
    assert.equal(dialog.timers.size, 0);
    assert.equal(apply.disabled, true);
    assert.deepEqual(options(), []);
    assert.match(status.textContent, /没有匹配/);

    query.value = broadQuery;
    query.dispatch("input");
    assert.deepEqual(options(), []);
    dialog.runTimers();
    assert.ok(options().length > 1);
    assert.equal(apply.disabled, true);

    query.value = exactQuery;
    query.dispatch("input");
    const filter = dialog.elements(`${prefix}-filter-option`).find((row) => row.dataset.value === "");
    assert.ok(filter);
    filter.dispatch("click");
    assert.equal(dialog.timers.size, 0);
    assert.equal(options()[0].title, exactTitle);
    query.value = missingQuery;
    query.dispatch("input");
    assert.equal(dialog.timers.size, 1);
    dialog.window.close();
    assert.equal(dialog.timers.size, 0);
    assert.equal(await result, undefined);
  });

  it("applies a unique exact result when Enter flushes a pending search", async (t) => {
    const { dialog, query, result } = await openMockSelector(t, open, prefix, missingQuery);
    query.value = exactQuery;
    query.dispatch("input");
    query.dispatch("keydown", "Enter");
    assert.equal(dialog.closed, true);
    assert.equal(dialog.timers.size, 0);
    assert.equal(title((await result)!), exactTitle);
  });
}
