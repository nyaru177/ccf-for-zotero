import {
  bindSelectorResults,
  createHtmlElement,
  mountSelectorStyles,
  selectorHost,
} from "./manualSelectorDialog";
import { getVenues } from "./matcher";
import type { DialogData } from "zotero-plugin-toolkit";
import {
  normalizeSelectorText,
  prepareSelectorQuery,
  scoreSelectorField,
  SelectorQuery,
} from "./selectorSearch";
import { CCFKind, CCFRank, CCFVenue, MatchResult } from "./types";

export interface VenueSearchFilters {
  kind?: "" | CCFKind;
  rank?: "" | CCFRank;
  category?: string;
}

export interface VenueSearchOption {
  venue: CCFVenue;
  score: number;
  exactMatch: boolean;
}

const kindLabels: Record<CCFKind, string> = {
  conference: "会议",
  journal: "期刊",
};

const rankOrder: Record<CCFRank, number> = {
  A: 0,
  T1: 1,
  B: 2,
  T2: 3,
  C: 4,
  T3: 5,
};

const categorySearchAliases: Record<string, string[]> = {
  "计算机体系结构/并行与分布计算/存储系统": [
    "architecture",
    "parallel computing",
    "distributed computing",
    "storage systems",
  ],
  计算机网络: ["network", "computer network", "networking"],
  网络与信息安全: ["security", "privacy", "information security"],
  "软件工程/系统软件/程序设计语言": [
    "software engineering",
    "systems software",
    "programming languages",
  ],
  "数据库/数据挖掘/内容检索": [
    "database",
    "data mining",
    "information retrieval",
    "retrieval",
  ],
  计算机科学理论: ["theory", "theoretical computer science"],
  计算机图形学与多媒体: ["graphics", "multimedia"],
  人工智能: ["ai", "artificial intelligence", "machine learning"],
  人机交互与普适计算: [
    "human computer interaction",
    "hci",
    "ubiquitous computing",
  ],
  "交叉/综合/新兴": ["interdisciplinary", "emerging", "general"],
  计算领域高质量科技期刊: [
    "chinese journal",
    "domestic journal",
    "high quality journal",
    "high-quality journal",
    "t1",
    "t2",
    "t3",
  ],
};

function venueCategoryFields(venue: CCFVenue): string[] {
  return [
    venue.category,
    kindLabels[venue.kind],
    venue.kind,
    venue.rank,
    `CCF ${venue.rank}`,
    ...(categorySearchAliases[venue.category] || []),
  ];
}

function venueSearchScore(venue: CCFVenue, query: SelectorQuery): number {
  const names = [venue.abbr, venue.fullName, ...(venue.aliases || [])]
    .map(normalizeSelectorText);
  for (const [index, text] of names.entries()) {
    if (
      text === query.text ||
      (query.compact.length >= 3 && text.replaceAll(" ", "") === query.compact)
    ) {
      return index === 0 ? 1200 : 1100;
    }
  }

  let matchScore = 0;
  for (const name of names) {
    const nameScore = scoreSelectorField(name, query);
    if (nameScore > 0) matchScore = Math.max(matchScore, nameScore + 220);
  }
  for (const field of venueCategoryFields(venue)) {
    matchScore = Math.max(
      matchScore,
      scoreSelectorField(normalizeSelectorText(field), query),
    );
  }
  return matchScore;
}

function compareVenues(a: CCFVenue, b: CCFVenue): number {
  return (
    a.kind.localeCompare(b.kind) ||
    a.category.localeCompare(b.category, "zh-CN") ||
    rankOrder[a.rank] - rankOrder[b.rank] ||
    (a.abbr || a.fullName).localeCompare(b.abbr || b.fullName)
  );
}

export function getCCFCategories(): string[] {
  return [...new Set(getVenues().map((venue) => venue.category))].sort((a, b) =>
    a.localeCompare(b, "zh-CN"),
  );
}

export function getVenueKindLabel(kind: CCFKind): string {
  return kindLabels[kind];
}

export function searchVenueOptions(
  query: string,
  filters: VenueSearchFilters = {},
  limit = 30,
): VenueSearchOption[] {
  const trimmedQuery = query.trim();
  const search = prepareSelectorQuery(trimmedQuery);
  if (trimmedQuery && !search.text) return [];

  return getVenues()
    .filter((venue) => !filters.kind || venue.kind === filters.kind)
    .filter((venue) => !filters.rank || venue.rank === filters.rank)
    .filter((venue) => !filters.category || venue.category === filters.category)
    .flatMap((venue) => {
      if (!trimmedQuery) {
        const score =
          300 - rankOrder[venue.rank] * 20 + (venue.kind === "conference" ? 4 : 0);
        return [{ venue, score, exactMatch: false }];
      }
      const matchScore = venueSearchScore(venue, search);
      if (matchScore === 0) return [];
      return [{ venue, score: matchScore, exactMatch: matchScore >= 1100 }];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (trimmedQuery ? rankOrder[a.venue.rank] - rankOrder[b.venue.rank] : 0) ||
        compareVenues(a.venue, b.venue),
    )
    .slice(0, limit);
}

export function venueToManualResult(venue: CCFVenue): MatchResult {
  const venueLabel = venue.abbr || venue.fullName;
  return {
    status: "matched",
    source: "manual",
    rank: venue.rank,
    officialRank: venue.rank,
    trackType: "main",
    abbr: venue.abbr,
    fullName: venue.fullName,
    category: venue.category,
    venueText: venueLabel,
    confidence: 1,
  };
}

export function groupVenuesForBrowse() {
  const groups = new Map<CCFKind, Map<string, Map<CCFRank, CCFVenue[]>>>();
  for (const venue of getVenues()) {
    const categoryMap = groups.get(venue.kind) || new Map();
    const rankMap = categoryMap.get(venue.category) || new Map();
    const venues = rankMap.get(venue.rank) || [];
    venues.push(venue);
    rankMap.set(venue.rank, venues);
    categoryMap.set(venue.category, rankMap);
    groups.set(venue.kind, categoryMap);
  }

  for (const categoryMap of groups.values()) {
    for (const rankMap of categoryMap.values()) {
      for (const venues of rankMap.values()) {
        venues.sort((a, b) => (a.abbr || a.fullName).localeCompare(b.abbr || b.fullName));
      }
    }
  }

  return groups;
}

const selectorStyles = `
      .ccf-selector {
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 9px;
        width: 100%;
        flex: 1 1 auto;
        height: 100%;
        min-width: 0;
        min-height: 0;
        padding: 12px;
        color: #1f2933;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 13px;
        line-height: 1.35;
        overflow: hidden;
      }
      .ccf-selector input {
        box-sizing: border-box;
        width: 100%;
        height: 34px;
        min-width: 0;
        flex: 0 0 auto;
        border: 1px solid #cfd6df;
        border-radius: 6px;
        padding: 5px 9px;
        color: #1f2933;
        background: #fff;
        font-family: inherit;
        font-size: 14px;
        line-height: 20px;
      }
      .ccf-filter-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        width: 100%;
        min-width: 0;
        position: relative;
        z-index: 30;
        flex: 0 0 auto;
      }
      .ccf-filter {
        flex: 1 1 135px;
        position: relative;
        min-width: 0;
        max-width: 100%;
      }
      .ccf-filter-trigger {
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        height: 34px;
        border: 1px solid #cfd6df;
        border-radius: 6px;
        padding: 0 10px;
        background: #f5f7fa;
        color: #111827;
        cursor: pointer;
        user-select: none;
      }
      .ccf-filter-trigger:focus {
        outline: 2px solid #79a8e8;
        outline-offset: 1px;
      }
      .ccf-filter-label {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ccf-filter-arrow {
        color: #52616b;
        flex: 0 0 auto;
      }
      .ccf-filter-menu {
        box-sizing: border-box;
        display: none;
        position: absolute;
        top: 38px;
        left: 0;
        width: 100%;
        max-height: 260px;
        overflow: auto;
        z-index: 100;
        border: 1px solid #ccd6e0;
        border-radius: 6px;
        background: #fff;
        box-shadow: 0 8px 20px rgba(15, 23, 42, 0.16);
      }
      .ccf-filter.open .ccf-filter-menu {
        display: block;
      }
      .ccf-filter-option {
        box-sizing: border-box;
        padding: 7px 10px;
        color: #1f2933;
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      .ccf-filter-option:hover,
      .ccf-filter-option.active {
        background: #e8f1ff;
      }
      .ccf-filter-group {
        box-sizing: border-box;
        padding: 7px 10px 4px;
        color: #6b7280;
        font-size: 11px;
        font-weight: 700;
        cursor: default;
        overflow-wrap: anywhere;
      }
      .ccf-result-meta {
        color: #52616b;
        font-size: 12px;
        flex: 0 0 auto;
      }
      .ccf-search-help {
        color: #52616b;
        font-size: 12px;
        flex: 0 0 auto;
      }
      .ccf-result-list {
        border: 1px solid #d8dee6;
        border-radius: 6px;
        flex: 1 1 0;
        min-height: 120px;
        min-width: 0;
        overflow: auto;
        background: #fff;
      }
      .ccf-option {
        box-sizing: border-box;
        display: block;
        width: 100%;
        min-width: 0;
        max-width: 100%;
        border-bottom: 1px solid #edf0f4;
        background: #fff;
        color: #1f2933;
        padding: 8px 10px 7px;
        cursor: pointer;
        user-select: none;
      }
      .ccf-option:hover {
        background: #f5f8fb;
      }
      .ccf-option.selected {
        background: #e8f1ff;
        outline: 2px solid #79a8e8;
        outline-offset: -2px;
      }
      .ccf-option-line {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr) max-content minmax(0, 1.4fr);
        align-items: center;
        gap: 8px;
        min-width: 0;
        line-height: 20px;
        max-width: 100%;
      }
      .ccf-option-line > *,
      .ccf-option > * {
        min-width: 0;
        max-width: 100%;
      }
      .ccf-rank-pill {
        border-radius: 999px;
        padding: 1px 7px;
        font-weight: 600;
        line-height: 18px;
        white-space: nowrap;
      }
      .ccf-rank-a {
        background: #dff3e8;
        color: #146c43;
      }
      .ccf-rank-b {
        background: #e8eefc;
        color: #2f56a6;
      }
      .ccf-rank-c {
        background: #fff2cc;
        color: #8a5a00;
      }
      .ccf-rank-t1 {
        background: #dcfce7;
        color: #166534;
      }
      .ccf-rank-t2 {
        background: #e0f2fe;
        color: #075985;
      }
      .ccf-rank-t3 {
        background: #fef3c7;
        color: #92400e;
      }
      .ccf-venue-abbr {
        font-weight: 700;
        color: #111827;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ccf-venue-meta {
        color: #52616b;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ccf-venue-full {
        display: block;
        margin-top: 3px;
        color: #394b59;
        font-size: 12px;
        line-height: 18px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ccf-dialog-status {
        min-height: 18px;
        color: #9b2c2c;
        font-size: 12px;
        flex: 0 0 auto;
      }
      @media (max-height: 420px) {
        .ccf-result-list {
          min-height: 0;
        }
      }
`;

export async function openManualVenueSelector(
  win: Window,
  initialQuery = "",
): Promise<CCFVenue | undefined> {
  const dialogData: DialogData = {};
  const dialog = new ztoolkit.Dialog(1, 1);
  let selectedVenue: CCFVenue | undefined;
  let applySelection: (() => void) | undefined;

  dialogData.loadCallback = () => {
    const doc = dialog.window.document;
    const root = doc.getElementById("ccf-selector-root") as HTMLElement | null;
    if (!root) {
      return;
    }

    mountSelectorStyles(doc, root, selectorStyles);

    let kindFilter: "" | CCFKind = "";
    let rankFilter: "" | CCFRank = "";
    let categoryFilter = "";
    let render = () => {};
    const filterControls: HTMLElement[] = [];

    const closeFilterMenus = (except?: HTMLElement) => {
      for (const control of filterControls) {
        if (control !== except) {
          control.classList.remove("open");
        }
      }
    };

    function createFilterControl<T extends string>(
      label: string,
      options: Array<{ value: T; label: string; group?: boolean }>,
      getValue: () => T,
      setValue: (value: T) => void,
    ) {
      const wrapper = createHtmlElement<HTMLDivElement>(doc, "div");
      wrapper.className = "ccf-filter";

      const trigger = createHtmlElement<HTMLDivElement>(doc, "div");
      trigger.className = "ccf-filter-trigger";
      trigger.setAttribute("role", "button");
      trigger.setAttribute("tabindex", "0");
      trigger.setAttribute("aria-label", label);

      const labelElement = createHtmlElement<HTMLSpanElement>(doc, "span");
      labelElement.className = "ccf-filter-label";
      trigger.appendChild(labelElement);

      const arrow = createHtmlElement<HTMLSpanElement>(doc, "span");
      arrow.className = "ccf-filter-arrow";
      arrow.textContent = "▾";
      trigger.appendChild(arrow);

      const menu = createHtmlElement<HTMLDivElement>(doc, "div");
      menu.className = "ccf-filter-menu";
      menu.setAttribute("role", "listbox");

      const optionElements: HTMLElement[] = [];
      const updateSelectedOption = () => {
        const currentValue = getValue();
        const currentOption =
          options.find((option) => option.value === currentValue) || options[0];
        labelElement.textContent = currentOption?.label || label;
        for (const optionElement of optionElements) {
          optionElement.classList.toggle(
            "active",
            optionElement.dataset.value === currentValue,
          );
        }
      };

      for (const option of options) {
        const optionElement = createHtmlElement<HTMLDivElement>(doc, "div");
        if (option.group) {
          optionElement.className = "ccf-filter-group";
          optionElement.textContent = option.label;
          menu.appendChild(optionElement);
          continue;
        }

        optionElement.className = "ccf-filter-option";
        optionElement.dataset.value = option.value;
        optionElement.textContent = option.label;
        optionElement.setAttribute("role", "option");
        optionElement.setAttribute("tabindex", "0");
        optionElement.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          setValue(option.value);
          updateSelectedOption();
          closeFilterMenus();
          render();
        });
        optionElement.addEventListener("keydown", (event) => {
          const keyboardEvent = event as KeyboardEvent;
          if (keyboardEvent.key === "Enter" || keyboardEvent.key === " ") {
            keyboardEvent.preventDefault();
            setValue(option.value);
            updateSelectedOption();
            closeFilterMenus();
            render();
          }
          if (keyboardEvent.key === "Escape") {
            closeFilterMenus();
          }
        });
        optionElements.push(optionElement);
        menu.appendChild(optionElement);
      }

      trigger.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const shouldOpen = !wrapper.classList.contains("open");
        closeFilterMenus(wrapper);
        wrapper.classList.toggle("open", shouldOpen);
      });
      trigger.addEventListener("keydown", (event) => {
        const keyboardEvent = event as KeyboardEvent;
        if (keyboardEvent.key === "Enter" || keyboardEvent.key === " ") {
          keyboardEvent.preventDefault();
          const shouldOpen = !wrapper.classList.contains("open");
          closeFilterMenus(wrapper);
          wrapper.classList.toggle("open", shouldOpen);
        }
        if (keyboardEvent.key === "Escape") {
          closeFilterMenus();
        }
      });

      wrapper.appendChild(trigger);
      wrapper.appendChild(menu);
      filterControls.push(wrapper);
      updateSelectedOption();
      return wrapper;
    }

    const queryInput = createHtmlElement<HTMLInputElement>(doc, "input");
    queryInput.id = "ccf-selector-query";
    queryInput.type = "search";
    queryInput.value = initialQuery;
    queryInput.placeholder =
      "搜索 CCF 目录：输入简称、全称、分类或英文领域词，例如 ACL、ACM MM、theory";
    root.appendChild(queryInput);

    const help = createHtmlElement<HTMLDivElement>(doc, "div");
    help.className = "ccf-search-help";
    help.textContent =
      "支持简称、全称、分类和英文领域词；A/B/C 与 T1/T2/T3 来自不同 CCF 目录。";
    root.appendChild(help);

    const filterRow = createHtmlElement<HTMLDivElement>(doc, "div");
    filterRow.className = "ccf-filter-row";
    root.appendChild(filterRow);

    filterRow.appendChild(
      createFilterControl<"" | CCFKind>(
        "类型",
        [
          { value: "", label: "全部类型" },
          { value: "conference", label: "会议" },
          { value: "journal", label: "期刊" },
        ],
        () => kindFilter,
        (value) => {
          kindFilter = value;
        },
      ),
    );

    filterRow.appendChild(
      createFilterControl<"" | CCFRank>(
        "等级",
        [
          { value: "", label: "全部等级" },
          { value: "" as "", label: "国际会议/期刊目录", group: true },
          { value: "A", label: "CCF A" },
          { value: "B", label: "CCF B" },
          { value: "C", label: "CCF C" },
          { value: "" as "", label: "高质量科技期刊目录", group: true },
          { value: "T1", label: "CCF T1" },
          { value: "T2", label: "CCF T2" },
          { value: "T3", label: "CCF T3" },
        ],
        () => rankFilter,
        (value) => {
          rankFilter = value;
        },
      ),
    );

    filterRow.appendChild(
      createFilterControl<string>(
        "分类",
        [
          { value: "", label: "全部分类" },
          ...getCCFCategories().map((category) => ({
            value: category,
            label: category,
          })),
        ],
        () => categoryFilter,
        (value) => {
          categoryFilter = value;
        },
      ),
    );

    const meta = createHtmlElement<HTMLDivElement>(doc, "div");
    meta.id = "ccf-selector-meta";
    meta.className = "ccf-result-meta";
    root.appendChild(meta);

    const list = createHtmlElement<HTMLDivElement>(doc, "div");
    list.id = "ccf-selector-list";
    list.className = "ccf-result-list";
    root.appendChild(list);

    const status = createHtmlElement<HTMLDivElement>(doc, "div");
    status.id = "ccf-selector-status";
    status.className = "ccf-dialog-status";
    root.appendChild(status);

    const controls = bindSelectorResults({
      win: dialog.window,
      queryInput,
      list,
      meta,
      status,
      search(query) {
        return searchVenueOptions(query, {
          kind: kindFilter,
          rank: rankFilter,
          category: categoryFilter,
        }, 40).map(({ venue, exactMatch }) => ({ value: venue, exactMatch }));
      },
      resultSummary: (count) => `显示 ${count} 个候选；单击选择，双击直接应用。`,
      onApply(value) {
        selectedVenue = value;
        dialog.window.close();
      },
      renderOption(venue) {
        const row = createHtmlElement<HTMLDivElement>(doc, "div");
        row.className = "ccf-option";
        row.title = venue.fullName;
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");

        const line = createHtmlElement<HTMLDivElement>(doc, "div");
        line.className = "ccf-option-line";

        const rank = createHtmlElement<HTMLSpanElement>(doc, "span");
        rank.className = `ccf-rank-pill ccf-rank-${venue.rank.toLowerCase()}`;
        rank.textContent = `CCF ${venue.rank}`;
        line.appendChild(rank);

        const abbr = createHtmlElement<HTMLSpanElement>(doc, "span");
        abbr.className = "ccf-venue-abbr";
        abbr.textContent = venue.abbr || venue.fullName;
        line.appendChild(abbr);

        const type = createHtmlElement<HTMLSpanElement>(doc, "span");
        type.className = "ccf-venue-meta";
        type.textContent = kindLabels[venue.kind];
        line.appendChild(type);

        const category = createHtmlElement<HTMLSpanElement>(doc, "span");
        category.className = "ccf-venue-meta";
        category.textContent = venue.category;
        line.appendChild(category);

        const fullName = createHtmlElement<HTMLSpanElement>(doc, "span");
        fullName.className = "ccf-venue-full";
        fullName.textContent = venue.fullName;
        const aliasPreview = (venue.aliases || [])
          .filter((alias) => alias !== venue.abbr && alias !== venue.fullName)
          .slice(0, 2)
          .join(" / ");
        if (aliasPreview) {
          fullName.textContent = `${venue.fullName} · 别名：${aliasPreview}`;
        }

        row.appendChild(line);
        row.appendChild(fullName);
        return row;
      },
    });
    render = controls.refresh;
    applySelection = controls.apply;
    dialogData.unloadCallback = controls.cancelPending;
    doc.addEventListener("click", (event) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".ccf-filter")) return;
      closeFilterMenus();
    });
  };

  dialog
    .setDialogData(dialogData)
    .addCell(0, 0, selectorHost("ccf-selector-root", "ccf-selector"))
    .addButton("取消", "cancel")
    .addButton("应用到所选条目", "apply", {
      noClose: true,
      callback: () => applySelection?.(),
    })
    .open("设置 CCF 来源", {
      centerscreen: true,
      width: 780,
      height: 620,
      resizable: true,
      fitContent: false,
    });

  await dialogData.unloadLock?.promise;
  return selectedVenue;
}
