const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SEARCH_DELAY_MS = 120;
const NO_MATCHES = "没有匹配的候选，无法应用。请更换关键词或放宽筛选条件。";

export function createHtmlElement<T extends HTMLElement>(
  doc: Document,
  tagName: string,
): T {
  return doc.createElementNS(XHTML_NS, tagName) as T;
}

export function selectorHost(id: string, className: string) {
  return {
    tag: "div",
    id,
    namespace: "html" as const,
    classList: [className],
    styles: {
      width: "100%",
      height: "100%",
      minWidth: "0",
      minHeight: "0",
      flex: "1 1 auto",
      display: "flex",
      overflow: "hidden",
    },
  };
}

export function mountSelectorStyles(
  doc: Document,
  root: HTMLElement,
  stylesheet: string,
) {
  const style = createHtmlElement<HTMLStyleElement>(doc, "style");
  style.textContent = `
    .manual-selector-cell {
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    ${stylesheet}
  `;
  // The toolkit wraps the host in a flexible grid row and cell above its buttons.
  root.parentElement?.classList.add("manual-selector-cell");
  root.parentElement?.parentElement?.classList.add("manual-selector-cell");
  (doc.head || root).appendChild(style);
}

export function bindSelectorResults<T>({
  win,
  queryInput,
  list,
  meta,
  status,
  search,
  renderOption,
  resultSummary,
  onApply,
  emptyMessage = NO_MATCHES,
}: {
  win: Window;
  queryInput: HTMLInputElement;
  list: HTMLElement;
  meta: HTMLElement;
  status: HTMLElement;
  search: (query: string) => Array<{ value: T; exactMatch: boolean }>;
  renderOption: (value: T) => HTMLElement;
  resultSummary: (count: number) => string;
  onApply: (value: T) => void;
  emptyMessage?: string;
}) {
  const applyButton = win.document.getElementById("apply") as HTMLButtonElement | null;
  let options: ReturnType<typeof search> = [];
  let rows: HTMLElement[] = [];
  let selectedIndex = -1;
  let selected: T | undefined;
  let automaticIndex = -1;
  let confirmed = false;
  let timer: number | undefined;
  let renderedQuery = "";

  status.setAttribute("role", "status");

  function cancelPending() {
    if (timer !== undefined) win.clearTimeout(timer);
    timer = undefined;
  }

  function canApply() {
    return (
      selected !== undefined && (confirmed || selectedIndex === automaticIndex)
    );
  }

  function select(index: number, explicit = false) {
    selectedIndex = index;
    selected = options[index]?.value;
    confirmed = explicit;
    rows.forEach((row, rowIndex) => {
      row.classList.toggle("selected", rowIndex === index);
      row.setAttribute("aria-pressed", String(rowIndex === index));
    });
    if (applyButton) applyButton.disabled = !canApply();
  }

  function focusRow(index: number, explicit: boolean) {
    select(index, explicit);
    rows[index]?.focus();
  }

  function promptSelection() {
    status.textContent = options.length
      ? `当前显示 ${options.length} 项候选，请点击或再按 Enter 确认选择。`
      : emptyMessage;
  }

  function apply() {
    if (selected !== undefined && canApply()) onApply(selected);
    else promptSelection();
  }

  function refresh() {
    cancelPending();
    renderedQuery = queryInput.value;
    options = search(renderedQuery);
    const uniqueExactMatch = options[0]?.exactMatch && !options[1]?.exactMatch;
    automaticIndex =
      renderedQuery.trim() && (uniqueExactMatch || options.length === 1) ? 0 : -1;

    meta.textContent = options.length ? resultSummary(options.length) : "没有匹配的候选。";
    status.textContent = options.length ? "" : emptyMessage;
    list.textContent = "";
    rows = options.map(({ value }, index) => {
      const row = renderOption(value);
      row.addEventListener("focus", () => {
        if (rows[index] === row && index !== selectedIndex) select(index);
      });
      row.addEventListener("click", () => {
        if (!flushPending() && rows[index] === row) select(index, true);
      });
      row.addEventListener("dblclick", () => {
        if (flushPending() || rows[index] !== row) return;
        select(index, true);
        apply();
      });
      row.addEventListener("keydown", (event) => {
        const { key, repeat } = event as KeyboardEvent;
        if (key !== "Enter" && key !== " " && key !== "ArrowDown" && key !== "ArrowUp") {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (flushPending() || rows[index] !== row || (key === "Enter" && repeat)) {
          return;
        }
        if (key === "ArrowDown" || key === "ArrowUp") {
          const next = index + (key === "ArrowDown" ? 1 : -1);
          focusRow(Math.max(0, Math.min(rows.length - 1, next)), true);
        } else {
          select(index, true);
          if (key === "Enter") apply();
        }
      });
      list.appendChild(row);
      return row;
    });
    select(automaticIndex);
  }

  function flushPending() {
    if (timer === undefined && renderedQuery === queryInput.value) return false;
    refresh();
    return true;
  }

  queryInput.addEventListener("input", () => {
    cancelPending();
    if (applyButton) applyButton.disabled = true;
    timer = win.setTimeout(refresh, SEARCH_DELAY_MS);
  });
  queryInput.addEventListener("keydown", (event) => {
    const { key, isComposing, repeat } = event as KeyboardEvent;
    if (isComposing || (key !== "Enter" && key !== "ArrowDown")) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "Enter" && repeat) return;
    flushPending();
    if (key === "ArrowDown") {
      if (rows.length) focusRow(0, true);
    } else if (canApply() || !rows.length) {
      apply();
    } else {
      focusRow(0, false);
      promptSelection();
    }
  });

  refresh();
  queryInput.focus();
  queryInput.select();

  return {
    refresh,
    cancelPending,
    apply() {
      flushPending();
      apply();
    },
  };
}
