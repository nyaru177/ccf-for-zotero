import {
  bindSelectorResults,
  createHtmlElement,
  mountSelectorStyles,
  selectorHost,
} from "./manualSelectorDialog";
import {
  ensureCASCatalog,
  getCASCatalog,
  getCASCatalogVersion,
} from "./casCatalog";
import { getCuratedAliasesForISSN } from "./casAbbreviations";
import { CASCatalog, CASJournal, CASMatchResult, CASZone } from "./casTypes";
import { normalizeISSN } from "./journalIdentity";
import type { DialogData } from "zotero-plugin-toolkit";
import {
  normalizeSelectorText,
  prepareSelectorQuery,
  scoreSelectorField,
  SelectorQuery,
} from "./selectorSearch";

export interface CASJournalSearchFilters {
  zone?: "" | CASZone;
  zoneScope?: "major" | "any";
  majorCategory?: string;
  minorCategory?: string;
  flag?: "" | "top" | "warned";
}

export interface CASJournalSearchOption {
  journal: CASJournal;
  score: number;
  exactMatch: boolean;
}

type ZoneFilterText =
  | ""
  | "major:1"
  | "major:2"
  | "major:3"
  | "major:4"
  | "any:1"
  | "any:2"
  | "any:3"
  | "any:4";

function formatISSN(value: string): string {
  const normalized = normalizeISSN(value);
  return normalized ? `${normalized.slice(0, 4)}-${normalized.slice(4)}` : value;
}

function getJournalISSNs(journal: CASJournal): string[] {
  return [
    ...new Set(
      [...(journal.issn || []), ...(journal.eissn || [])]
        .map((value) => normalizeISSN(value))
        .filter((value): value is string => Boolean(value)),
    ),
  ];
}

interface PrecomputedCASJournal {
  journal: CASJournal;
  titles: string[];
  compactTitles: string[];
  issns: Set<string>;
  fields: string[];
  zones: number;
  majorZones: number;
  browseScore: number;
  tieBreaker: number;
}

interface PrecomputedCASCatalog {
  journals: PrecomputedCASJournal[];
}

const precomputedCatalogs = new WeakMap<CASCatalog, PrecomputedCASCatalog>();
const INDEX_BATCH_SIZE = 1024;

function createCatalogPrecomputer(catalog: CASCatalog) {
  // Category and flag text recur throughout the catalog.
  const normalizedFields = new Map<string, string>();
  const normalize = (value: string) => {
    let text = normalizedFields.get(value);
    if (text === undefined) {
      text = normalizeSelectorText(value);
      normalizedFields.set(value, text);
    }
    return text;
  };

  function precomputeJournal(journal: CASJournal): PrecomputedCASJournal {
    const issns = getJournalISSNs(journal);
    const curatedAliases = issns.flatMap((issn) => getCuratedAliasesForISSN(issn));
    const titles = [
      journal.title,
      journal.titleZh || "",
      journal.abbreviation || "",
      ...(journal.aliases || []),
      ...curatedAliases,
    ].map(normalize);
    const majorPlacements = journal.majorPlacements || [];
    const minorPlacements = journal.minorPlacements || [];
    const placements = [...majorPlacements, ...minorPlacements];
    let zones = 0;
    let majorZones = 0;
    let bestZone = 4;
    for (const { zone } of majorPlacements) {
      majorZones |= 1 << zone;
    }
    for (const { zone } of placements) {
      zones |= 1 << zone;
      bestZone = Math.min(bestZone, zone);
    }
    const bestMajorZone = majorPlacements[0]?.zone || 4;
    return {
      journal,
      titles,
      compactTitles: titles.map((title) => title.replaceAll(" ", "")),
      issns: new Set(issns),
      fields: [...new Set([
        ...titles,
        ...issns,
        ...issns.map((issn) => `${issn.slice(0, 4)} ${issn.slice(4)}`.toLowerCase()),
        ...placements.flatMap(({ category, zone }) => [
          normalize(category),
          normalize(`${category} ${zone}区`),
        ]),
        journal.isTop ? "top 顶级 top期刊" : "",
        journal.isWarned ? "warned 预警 预警期刊" : "",
      ])].filter(Boolean),
      zones,
      majorZones,
      browseScore: 300 - bestZone * 20 + (journal.isTop ? 15 : 0),
      tieBreaker: 40 - bestMajorZone * 10 + (journal.isTop ? 12 : 0),
    };
  }

  const journals: PrecomputedCASJournal[] = [];
  return (batchSize: number) => {
    const end = Math.min(journals.length + batchSize, catalog.journals.length);
    for (let index = journals.length; index < end; index++) {
      journals.push(precomputeJournal(catalog.journals[index]));
    }
    if (end < catalog.journals.length) return;
    journals.sort(
      (a, b) => b.browseScore - a.browseScore || compareCASJournals(a.journal, b.journal),
    );
    const precomputed = { journals };
    precomputedCatalogs.set(catalog, precomputed);
    return precomputed;
  };
}

async function prepareSelectorCatalog(catalog: CASCatalog): Promise<void> {
  if (precomputedCatalogs.has(catalog)) return;
  const precompute = createCatalogPrecomputer(catalog);
  while (!precomputedCatalogs.has(catalog) && !precompute(INDEX_BATCH_SIZE)) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

function journalSearchScore(
  entry: PrecomputedCASJournal,
  query: SelectorQuery,
  issnQuery: string | undefined,
): number {
  if (issnQuery && entry.issns.has(issnQuery)) return 1400;

  for (let i = 0; i < entry.titles.length; i++) {
    if (
      entry.titles[i] === query.text ||
      (query.compact.length >= 3 && entry.compactTitles[i] === query.compact)
    ) {
      return [1250, 1200, 1150][i] ?? 1100;
    }
  }

  let matchScore = 0;
  for (const field of entry.fields) {
    matchScore = Math.max(matchScore, scoreSelectorField(field, query));
  }
  return matchScore;
}

function matchesFilters(
  { journal, zones, majorZones }: PrecomputedCASJournal,
  filters: CASJournalSearchFilters,
): boolean {
  if (filters.zone) {
    const scope = filters.zoneScope || (filters.minorCategory ? "any" : "major");
    const mask = scope === "any" ? zones : majorZones;
    if (!(mask & (1 << filters.zone))) return false;
  }
  if (filters.flag === "top" && !journal.isTop) return false;
  if (filters.flag === "warned" && !journal.isWarned) return false;
  if (
    filters.majorCategory &&
    !journal.majorPlacements?.some(
      (placement) => placement.category === filters.majorCategory,
    )
  ) {
    return false;
  }
  if (
    filters.minorCategory &&
    !journal.minorPlacements?.some(
      (placement) => placement.category === filters.minorCategory,
    )
  ) {
    return false;
  }
  return true;
}

function compareCASJournals(a: CASJournal, b: CASJournal): number {
  const aZone = a.majorPlacements?.[0]?.zone || a.minorPlacements?.[0]?.zone || 4;
  const bZone = b.majorPlacements?.[0]?.zone || b.minorPlacements?.[0]?.zone || 4;
  return (
    aZone - bZone ||
    (a.abbreviation || a.title).localeCompare(b.abbreviation || b.title)
  );
}

export function getCASMajorCategories(catalog: CASCatalog = getCASCatalog()): string[] {
  return [
    ...new Set(
      catalog.journals.flatMap((journal) =>
        (journal.majorPlacements || []).map((placement) => placement.category),
      ),
    ),
  ].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function getCASMinorCategories(catalog: CASCatalog = getCASCatalog()): string[] {
  return [
    ...new Set(
      catalog.journals.flatMap((journal) =>
        (journal.minorPlacements || []).map((placement) => placement.category),
      ),
    ),
  ].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function searchCASJournalOptions(
  query: string,
  filters: CASJournalSearchFilters = {},
  limit = 40,
  catalog: CASCatalog = getCASCatalog(),
): CASJournalSearchOption[] {
  if (limit === 0) return [];
  const trimmedQuery = query.trim();
  const search = prepareSelectorQuery(trimmedQuery);
  if (trimmedQuery && !search.text) return [];
  const issnQuery = /^(?:(?:[ep]-?)?issn\s*:?\s*)?[0-9]{4}[- ]?[0-9]{3}[0-9x]$/i.test(
    trimmedQuery,
  )
    ? normalizeISSN(trimmedQuery)
    : undefined;
  const options: Array<CASJournalSearchOption & { tieBreaker: number }> = [];
  const precomputed = precomputedCatalogs.get(catalog) ??
    createCatalogPrecomputer(catalog)(catalog.journals.length)!;
  for (const entry of precomputed.journals) {
    if (!matchesFilters(entry, filters)) continue;
    const matchScore = trimmedQuery
      ? journalSearchScore(entry, search, issnQuery)
      : entry.browseScore;
    if (matchScore === 0) continue;
    options.push({
      journal: entry.journal,
      score: matchScore,
      exactMatch: Boolean(trimmedQuery) && matchScore >= 1100,
      tieBreaker: entry.tieBreaker,
    });
    if (!trimmedQuery && options.length === limit) break;
  }
  if (trimmedQuery) {
    options.sort(
      (a, b) =>
        b.score - a.score ||
        b.tieBreaker - a.tieBreaker ||
        compareCASJournals(a.journal, b.journal),
    );
  }
  return options.slice(0, limit).map(({ journal, score, exactMatch }) => ({
    journal,
    score,
    exactMatch,
  }));
}

export function casJournalToManualResult(
  journal: CASJournal,
): CASMatchResult {
  return {
    status: "matched",
    source: "manual",
    journalKey: journal.key,
    journalTitle: journal.title,
    abbreviation: journal.abbreviation,
    issn: getJournalISSNs(journal),
    majorPlacements: journal.majorPlacements,
    minorPlacements: journal.minorPlacements,
    isTop: journal.isTop,
    isWarned: journal.isWarned,
    venueText: journal.abbreviation || journal.title,
    matchedField: "manual",
    matchedValue: journal.abbreviation || journal.title,
    matchMethod: "用户手动选择 CAS 期刊",
    confidence: 1,
    catalogVersion: getCASCatalogVersion(),
  };
}

function primaryCASLabel(journal: CASJournal): string {
  const placement = journal.majorPlacements?.[0] || journal.minorPlacements?.[0];
  return placement ? `CAS ${placement.zone}区` : "CAS";
}

const selectorStyles = `
      .cas-selector {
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
      .cas-selector input {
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
      .cas-filter-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        width: 100%;
        min-width: 0;
        position: relative;
        z-index: 30;
        flex: 0 0 auto;
      }
      .cas-filter {
        flex: 1 1 135px;
        position: relative;
        min-width: 0;
        max-width: 100%;
      }
      .cas-filter-trigger {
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
      .cas-filter-trigger:focus {
        outline: 2px solid #79a8e8;
        outline-offset: 1px;
      }
      .cas-filter-label {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cas-filter-arrow {
        color: #52616b;
        flex: 0 0 auto;
      }
      .cas-filter-menu {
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
      .cas-filter.open .cas-filter-menu {
        display: block;
      }
      .cas-filter-option {
        box-sizing: border-box;
        padding: 7px 10px;
        color: #1f2933;
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      .cas-filter-option:hover,
      .cas-filter-option.active {
        background: #e8f1ff;
      }
      .cas-search-help,
      .cas-result-meta,
      .cas-dialog-status {
        color: #52616b;
        font-size: 12px;
        flex: 0 0 auto;
      }
      .cas-dialog-status {
        min-height: 18px;
        color: #9b2c2c;
      }
      .cas-result-list {
        border: 1px solid #d8dee6;
        border-radius: 6px;
        flex: 1 1 0;
        min-height: 120px;
        min-width: 0;
        overflow: auto;
        background: #fff;
      }
      .cas-option {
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
      .cas-option:hover {
        background: #f5f8fb;
      }
      .cas-option.selected {
        background: #e8f1ff;
        outline: 2px solid #79a8e8;
        outline-offset: -2px;
      }
      .cas-option-line {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr) minmax(0, 1.4fr);
        align-items: center;
        gap: 8px;
        min-width: 0;
        line-height: 20px;
        max-width: 100%;
      }
      .cas-option-line > *,
      .cas-option > * {
        min-width: 0;
        max-width: 100%;
      }
      .cas-zone-pill {
        border-radius: 999px;
        padding: 1px 7px;
        font-weight: 600;
        line-height: 18px;
        white-space: nowrap;
        background: #e0f2fe;
        color: #075985;
      }
      .cas-journal-abbr {
        font-weight: 700;
        color: #111827;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cas-journal-meta,
      .cas-journal-full {
        color: #52616b;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cas-journal-full {
        display: block;
        margin-top: 3px;
        color: #394b59;
        font-size: 12px;
        line-height: 18px;
      }
      .cas-option.selected .cas-journal-full,
      .cas-option:focus .cas-journal-full {
        white-space: normal;
      }
      @media (max-height: 420px) {
        .cas-result-list {
          min-height: 0;
        }
      }
`;

export async function openManualCASJournalSelector(
  win: Window,
  initialQuery = "",
): Promise<CASJournal | undefined> {
  const catalog = await ensureCASCatalog();
  await prepareSelectorCatalog(catalog);
  const dialogData: DialogData = {};
  const dialog = new ztoolkit.Dialog(1, 1);
  let selectedJournal: CASJournal | undefined;
  let applySelection: (() => void) | undefined;

  dialogData.loadCallback = () => {
    const doc = dialog.window.document;
    const root = doc.getElementById("cas-selector-root") as HTMLElement | null;
    if (!root) return;

    mountSelectorStyles(doc, root, selectorStyles);

    let zoneFilter: "" | CASZone = "";
    let zoneScope: "major" | "any" = "major";
    let majorCategoryFilter = "";
    let minorCategoryFilter = "";
    let flagFilter: "" | "top" | "warned" = "";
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
      options: Array<{ value: T; label: string }>,
      getValue: () => T,
      setValue: (value: T) => void,
    ) {
      const wrapper = createHtmlElement<HTMLDivElement>(doc, "div");
      wrapper.className = "cas-filter";

      const trigger = createHtmlElement<HTMLDivElement>(doc, "div");
      trigger.className = "cas-filter-trigger";
      trigger.setAttribute("role", "button");
      trigger.setAttribute("tabindex", "0");
      trigger.setAttribute("aria-label", label);

      const labelElement = createHtmlElement<HTMLSpanElement>(doc, "span");
      labelElement.className = "cas-filter-label";
      trigger.appendChild(labelElement);

      const arrow = createHtmlElement<HTMLSpanElement>(doc, "span");
      arrow.className = "cas-filter-arrow";
      arrow.textContent = "▾";
      trigger.appendChild(arrow);

      const menu = createHtmlElement<HTMLDivElement>(doc, "div");
      menu.className = "cas-filter-menu";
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
        optionElement.className = "cas-filter-option";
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
          if (keyboardEvent.key === "Escape") closeFilterMenus();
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
        if (keyboardEvent.key === "Escape") closeFilterMenus();
      });

      wrapper.appendChild(trigger);
      wrapper.appendChild(menu);
      filterControls.push(wrapper);
      updateSelectedOption();
      return wrapper;
    }

    const queryInput = createHtmlElement<HTMLInputElement>(doc, "input");
    queryInput.id = "cas-selector-query";
    queryInput.type = "search";
    queryInput.value = initialQuery;
    queryInput.placeholder = "搜索 CAS 期刊：输入 ISSN、简称、全称或分类";
    root.appendChild(queryInput);

    const help = createHtmlElement<HTMLDivElement>(doc, "div");
    help.className = "cas-search-help";
    help.textContent =
      "CAS 只适用于期刊；优先使用 ISSN，其次使用期刊简称和全称。";
    root.appendChild(help);

    const filterRow = createHtmlElement<HTMLDivElement>(doc, "div");
    filterRow.className = "cas-filter-row";
    root.appendChild(filterRow);

    filterRow.appendChild(
      createFilterControl<ZoneFilterText>(
        "分区",
        [
          { value: "", label: "全部分区" },
          { value: "major:1", label: "大类 1区" },
          { value: "major:2", label: "大类 2区" },
          { value: "major:3", label: "大类 3区" },
          { value: "major:4", label: "大类 4区" },
          { value: "any:1", label: "任一分区 1区（含小类）" },
          { value: "any:2", label: "任一分区 2区（含小类）" },
          { value: "any:3", label: "任一分区 3区（含小类）" },
          { value: "any:4", label: "任一分区 4区（含小类）" },
        ],
        () => (zoneFilter ? (`${zoneScope}:${zoneFilter}` as ZoneFilterText) : ""),
        (value) => {
          if (!value) {
            zoneFilter = "";
            zoneScope = "major";
          } else {
            const [scope, zone] = value.split(":");
            zoneScope = scope === "any" ? "any" : "major";
            zoneFilter = Number(zone) as CASZone;
          }
        },
      ),
    );

    filterRow.appendChild(
      createFilterControl<string>(
        "大类",
        [
          { value: "", label: "全部大类" },
          ...getCASMajorCategories(catalog).map((category) => ({
            value: category,
            label: category,
          })),
        ],
        () => majorCategoryFilter,
        (value) => {
          majorCategoryFilter = value;
        },
      ),
    );

    filterRow.appendChild(
      createFilterControl<string>(
        "小类",
        [
          { value: "", label: "全部小类" },
          ...getCASMinorCategories(catalog).map((category) => ({
            value: category,
            label: category,
          })),
        ],
        () => minorCategoryFilter,
        (value) => {
          minorCategoryFilter = value;
        },
      ),
    );

    filterRow.appendChild(
      createFilterControl<"" | "top" | "warned">(
        "标记",
        [
          { value: "", label: "全部标记" },
          { value: "top", label: "Top" },
          { value: "warned", label: "预警" },
        ],
        () => flagFilter,
        (value) => {
          flagFilter = value;
        },
      ),
    );

    const meta = createHtmlElement<HTMLDivElement>(doc, "div");
    meta.className = "cas-result-meta";
    root.appendChild(meta);

    const list = createHtmlElement<HTMLDivElement>(doc, "div");
    list.className = "cas-result-list";
    root.appendChild(list);

    const status = createHtmlElement<HTMLDivElement>(doc, "div");
    status.className = "cas-dialog-status";
    root.appendChild(status);

    const controls = bindSelectorResults({
      win: dialog.window,
      queryInput,
      list,
      meta,
      status,
      search(query) {
        return searchCASJournalOptions(query, {
          zone: zoneFilter,
          zoneScope,
          majorCategory: majorCategoryFilter,
          minorCategory: minorCategoryFilter,
          flag: flagFilter,
        }, 50, catalog).map(({ journal, exactMatch }) => ({ value: journal, exactMatch }));
      },
      resultSummary: (count) => `显示 ${count} 本候选期刊；单击选择，双击直接应用。`,
      emptyMessage: "没有匹配的候选，无法应用。若搜索简称未命中，可改用 ISSN 或期刊全称检索。",
      onApply(value) {
        selectedJournal = value;
        dialog.window.close();
      },
      renderOption(journal) {
        const row = createHtmlElement<HTMLDivElement>(doc, "div");
        row.className = "cas-option";
        row.title = journal.title;
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");

        const line = createHtmlElement<HTMLDivElement>(doc, "div");
        line.className = "cas-option-line";

        const zone = createHtmlElement<HTMLSpanElement>(doc, "span");
        zone.className = "cas-zone-pill";
        zone.textContent = primaryCASLabel(journal);
        line.appendChild(zone);

        const abbr = createHtmlElement<HTMLSpanElement>(doc, "span");
        abbr.className = "cas-journal-abbr";
        abbr.textContent = journal.abbreviation || journal.title;
        line.appendChild(abbr);

        const firstISSN = getJournalISSNs(journal)[0];
        const metaText = createHtmlElement<HTMLSpanElement>(doc, "span");
        metaText.className = "cas-journal-meta";
        metaText.textContent = [
          journal.majorPlacements?.[0]?.category,
          journal.isTop ? "Top" : "",
          journal.isWarned ? "预警" : "",
          firstISSN ? formatISSN(firstISSN) : "",
        ]
          .filter(Boolean)
          .join(" · ");
        line.appendChild(metaText);

        const fullName = createHtmlElement<HTMLSpanElement>(doc, "span");
        fullName.className = "cas-journal-full";
        const minorPreview = (journal.minorPlacements || [])
          .slice(0, 2)
          .map((placement) => `${placement.category} ${placement.zone}区`)
          .join("；");
        const majorZone = journal.majorPlacements?.[0]?.zone;
        const higherMinor = (journal.minorPlacements || []).find(
          (placement) => majorZone !== undefined && placement.zone < majorZone,
        );
        const zoneNote = higherMinor
          ? `大类 ${majorZone}区 · 小类 ${higherMinor.zone}区`
          : "";
        fullName.textContent = [
          journal.title,
          zoneNote,
          minorPreview ? `小类：${minorPreview}` : "",
        ]
          .filter(Boolean)
          .join(" · ");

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
      if (target?.closest?.(".cas-filter")) return;
      closeFilterMenus();
    });
  };

  dialog
    .setDialogData(dialogData)
    .addCell(0, 0, selectorHost("cas-selector-root", "cas-selector"))
    .addButton("取消", "cancel")
    .addButton("应用到所选条目", "apply", {
      noClose: true,
      callback: () => applySelection?.(),
    })
    .open("设置 CAS 期刊分区", {
      centerscreen: true,
      width: 840,
      height: 640,
      resizable: true,
      fitContent: false,
    });

  await dialogData.unloadLock?.promise;
  return selectedJournal;
}
