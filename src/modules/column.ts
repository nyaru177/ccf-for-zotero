import { config } from "../../package.json";
import { formatNonCcfVenueText } from "./nonCcfAliases";
import { getNonMainDisplaySettings } from "./pluginPrefs";
import { getColumnDisplayState } from "./rankService";
import {
  CustomTrackPolicies,
  CustomTrackPolicy,
  ItemRankState,
  NonMainDisplaySettings,
  VenueTrackType,
} from "./types";

const dataKey = "ccfForZoteroRank";
const sortDataSeparator = "\u001e";
const cellTitleSeparator = "\u001f";
const BADGE_STYLE_ID = "ccf-for-zotero-column-styles";

type NonMainTrack = Exclude<VenueTrackType, "main" | "unknown">;

const rankSortOrder: Record<string, string> = {
  A: "010",
  B: "030",
  C: "050",
  T1: "110",
  T2: "120",
  T3: "130",
};

const trackMeta: Record<NonMainTrack, { code: string; label: string; shortLabel: string }> = {
  findings: { code: "F", label: "Findings", shortLabel: "F" },
  workshop: { code: "W", label: "Workshop", shortLabel: "W" },
  short: { code: "S", label: "Short Paper", shortLabel: "S" },
  demo: { code: "D", label: "Demo", shortLabel: "D" },
  industry: { code: "I", label: "Industry", shortLabel: "I" },
  extended: { code: "EA", label: "Extended Abstract", shortLabel: "EA" },
};

const nonMainSortOrder: Record<string, string> = {
  "A-F": "020",
  "B*": "032",
  "A-W": "035",
  "B-F": "040",
  "A-S": "042",
  "A-I": "044",
  "A-D": "045",
  "A-EA": "046",
  "C*": "052",
  "B-W": "055",
  "C-F": "060",
  "B-S": "062",
  "B-I": "064",
  "B-D": "065",
  "B-EA": "066",
  "C-W": "070",
  "C-S": "072",
  "C-I": "074",
  "C-D": "075",
  "C-EA": "076",
};

const downgradeRankMap: Record<string, string | undefined> = {
  A: "B*",
  B: "C*",
};

function isNonMainTrack(trackType?: VenueTrackType): trackType is NonMainTrack {
  return Boolean(trackType && trackType in trackMeta);
}

function packColumnData(
  sortKey: string,
  display: string,
  title = display,
): string {
  const cellData =
    title === display ? display : `${display}${cellTitleSeparator}${title}`;
  return `${sortKey}${sortDataSeparator}${cellData}`;
}

export function unpackColumnData(data: string): {
  sortKey: string;
  display: string;
  title: string;
} {
  const [sortKey, cellData = ""] = data.includes(sortDataSeparator)
    ? data.split(sortDataSeparator)
    : ["900", data];
  const [display, title] = cellData.split(cellTitleSeparator);
  return {
    sortKey,
    display: display || "",
    title: title || display || "",
  };
}

function formatTimestamp(value?: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function getCatalogLabel(state: ItemRankState): string | undefined {
  if (state.status !== "matched") return undefined;
  return state.rank?.startsWith("T") ? "2025 高质量期刊" : "2026 国际目录";
}

function getCustomPolicyForTrack(
  track: NonMainTrack,
  policies: CustomTrackPolicies,
): CustomTrackPolicy {
  if (track === "findings" || track === "workshop" || track === "short" || track === "demo") {
    return policies[track];
  }
  return "tag-only";
}

interface NonMainRenderPlan {
  display: string;
  sortBucket: string;
  downgradedRank?: string;
}

function resolveNonMainPlan(
  state: ItemRankState,
  track: NonMainTrack,
  settings: NonMainDisplaySettings,
): NonMainRenderPlan {
  const meta = trackMeta[track];
  const parentRank = state.parentRank;
  const parentAbbr = state.parentAbbr;
  const sortEnabled = settings.distinguishNonMainInList && settings.includeNonMainInSort;

  if (!settings.distinguishNonMainInList || settings.nonMainDisplayMode === "strict") {
    const display = parentAbbr
      ? `None · ${meta.label} | ${parentAbbr}`
      : `None · ${meta.label}`;
    return { display, sortBucket: "700" };
  }

  if (settings.nonMainDisplayMode === "custom") {
    const policy = getCustomPolicyForTrack(track, settings.customTrackPolicies);
    if (policy === "strict-none") {
      const display = parentAbbr
        ? `None · ${meta.label} | ${parentAbbr}`
        : `None · ${meta.label}`;
      return { display, sortBucket: "700" };
    }
    if (policy === "downgrade-1" && parentRank && parentAbbr) {
      const downgraded = downgradeRankMap[parentRank];
      if (downgraded) {
        return {
          display: `${downgraded} | ${parentAbbr} ${meta.label}`,
          sortBucket: sortEnabled ? nonMainSortOrder[downgraded] || "078" : "700",
          downgradedRank: downgraded,
        };
      }
      return {
        display: `None · ${meta.label} | ${parentAbbr}`,
        sortBucket: "700",
      };
    }
  }

  // Enhanced mode (and custom "tag-only" fallback):
  if (parentRank && parentAbbr) {
    const tag = `${parentRank}-${meta.code}`;
    return {
      display: `${tag} | ${parentAbbr}`,
      sortBucket: sortEnabled ? nonMainSortOrder[tag] || "078" : "700",
    };
  }

  return {
    display: meta.label,
    sortBucket: sortEnabled ? "650" : "700",
  };
}

function getSortKey(
  state: ItemRankState,
  display: string,
  sortBucketOverride?: string,
): string {
  if (state.status === "ignored") return "990";
  if (state.status === "matched" && state.rank) {
    const name = state.abbr || state.fullName || state.venueText || display;
    return `${rankSortOrder[state.rank] || "190"}|${name}`;
  }
  if (sortBucketOverride) return `${sortBucketOverride}|${display}`;
  if (state.status === "none") return `700|${display}`;
  if (state.status === "preprint") return `800|${display}`;
  return `900|${display}`;
}

function buildNonMainTooltip(
  state: ItemRankState,
  track: NonMainTrack,
  settings: NonMainDisplaySettings,
  downgradedRank?: string,
): string {
  const meta = trackMeta[track];
  const header = state.parentAbbr ? `${state.parentAbbr} · ${meta.label}` : meta.label;
  const lines = [header];
  if (state.conflictReason === "parent-conflict") {
    lines.push(
      `冲突提示：主会线索不一致（${state.candidateNames?.join(" vs ") || ""}），已回退为仅标记类型`,
    );
  } else if (settings.showParentVenueInTooltip && state.parentAbbr) {
    const parentLabel =
      state.parentFullName && state.parentFullName !== state.parentAbbr
        ? `${state.parentAbbr}（${state.parentFullName}）`
        : state.parentAbbr;
    lines.push(`关联主会：${parentLabel}`);
    if (state.parentRank) lines.push(`主会等级：CCF ${state.parentRank}`);
  }
  lines.push(`论文类型：${meta.label}`);
  if (downgradedRank) {
    lines.push(`参考等级：${downgradedRank}（自定义参考等级，非官方）`);
  }
  lines.push("目录状态：不计入 CCF 正式目录");
  const evidenceText = state.evidence?.length
    ? state.evidence.slice(0, 3).join("；")
    : state.matchedField
      ? `${state.matchedField}${state.matchedValue ? ` · ${state.matchedValue}` : ""}`
      : state.matchMethod;
  if (evidenceText) lines.push(`识别依据：${evidenceText}`);
  return lines.join("\n");
}

function buildTooltip(state: ItemRankState, display: string): string {
  if (!display) return "";
  const lines = [display];
  const catalog = getCatalogLabel(state);
  if (state.category || catalog) {
    lines.push([state.category, catalog].filter(Boolean).join(" · "));
  }
  if (state.secondaryCatalog) {
    lines.push(`另见：${state.secondaryCatalog}`);
  }
  const source = state.matchedField
    ? `${state.matchedField}${state.matchMethod ? ` · ${state.matchMethod}` : ""}`
    : state.matchMethod;
  if (source) lines.push(`来源：${source}`);
  const updatedAt = formatTimestamp(state.updatedAt);
  if (updatedAt) lines.push(`更新：${updatedAt}`);
  return lines.slice(0, 5).join("\n");
}

export function formatColumnDataForState(
  state: ItemRankState,
  displaySettings?: NonMainDisplaySettings,
): string {
  const settings = displaySettings ?? getNonMainDisplaySettings();
  let display = "";
  let title = "";
  let sortBucketOverride: string | undefined;

  if (state.status === "ignored") {
    return packColumnData(
      getSortKey(state, display),
      display,
      "已忽略（可在右键菜单恢复自动匹配）",
    );
  }
  if (state.status === "preprint") {
    display = state.venueText ? `Preprint | ${state.venueText}` : "Preprint";
  } else if (state.status === "unknown") {
    display = "Unknown";
  } else if (state.status === "none" && isNonMainTrack(state.trackType)) {
    const plan = resolveNonMainPlan(state, state.trackType, settings);
    display = plan.display;
    sortBucketOverride = plan.sortBucket;
    title = buildNonMainTooltip(state, state.trackType, settings, plan.downgradedRank);
  } else if (state.status === "none") {
    const originalVenue = state.venueText || "Venue";
    const displayVenue = formatNonCcfVenueText(originalVenue);
    display = `CCF None | ${displayVenue}`;
    title = buildTooltip(state, `CCF None | ${originalVenue}`);
  } else if (state.status === "matched" && state.rank) {
    const venueName = state.abbr || state.fullName || state.venueText || "";
    display = venueName ? `CCF ${state.rank} | ${venueName}` : `CCF ${state.rank}`;
  } else {
    display = "Unknown";
  }

  if (!title) title = buildTooltip(state, display);
  return packColumnData(getSortKey(state, display, sortBucketOverride), display, title);
}

interface BadgeStyle {
  background: string;
  color: string;
  border: string;
  borderStyle: "solid" | "dashed" | "dotted";
}

function getBadgeColors(text: string): BadgeStyle {
  // Official main catalog ranks (solid background, solid border)
  if (text.startsWith("CCF A |") || text === "CCF A") {
    return { background: "#dff3e8", color: "#146c43", border: "#b7dfc8", borderStyle: "solid" };
  }
  if (text.startsWith("CCF B |") || text === "CCF B") {
    return { background: "#e8eefc", color: "#2f56a6", border: "#c8d5f6", borderStyle: "solid" };
  }
  if (text.startsWith("CCF C |") || text === "CCF C") {
    return { background: "#fff2cc", color: "#8a5a00", border: "#ead083", borderStyle: "solid" };
  }
  if (text.startsWith("CCF T1 |") || text === "CCF T1") {
    return { background: "#dcfce7", color: "#166534", border: "#bbf7d0", borderStyle: "solid" };
  }
  if (text.startsWith("CCF T2 |") || text === "CCF T2") {
    return { background: "#e0f2fe", color: "#075985", border: "#bae6fd", borderStyle: "solid" };
  }
  if (text.startsWith("CCF T3 |") || text === "CCF T3") {
    return { background: "#fef3c7", color: "#92400e", border: "#fde68a", borderStyle: "solid" };
  }

  // Findings (lighter same-hue tint, solid border)
  if (text.startsWith("A-F |")) {
    return { background: "#eefaf3", color: "#146c43", border: "#8fd4b0", borderStyle: "solid" };
  }
  if (text.startsWith("B-F |")) {
    return { background: "#eef4ff", color: "#2f56a6", border: "#a8c0f0", borderStyle: "solid" };
  }
  if (text.startsWith("C-F |")) {
    return { background: "#fff9e0", color: "#8a5a00", border: "#e5ca72", borderStyle: "solid" };
  }

  // Workshop (light tint, dashed border)
  if (text.startsWith("A-W |")) {
    return { background: "#e6f6fa", color: "#0e7490", border: "#7dd3e8", borderStyle: "dashed" };
  }
  if (text.startsWith("B-W |")) {
    return { background: "#fef9e7", color: "#92400e", border: "#e8c468", borderStyle: "dashed" };
  }
  if (text.startsWith("C-W |")) {
    return { background: "#fff3e6", color: "#9a3412", border: "#f0b984", borderStyle: "dashed" };
  }
  if (text === "Workshop") {
    return { background: "#eef2f6", color: "#475569", border: "#94a3b8", borderStyle: "dashed" };
  }

  // Short / Demo / Industry / Extended Abstract (light tint, dotted border)
  if (/^[ABC]-(?:S|D|I|EA) \|/.test(text)) {
    const rank = text[0];
    if (rank === "A") {
      return { background: "#eefaf3", color: "#146c43", border: "#8fd4b0", borderStyle: "dotted" };
    }
    if (rank === "B") {
      return { background: "#eef4ff", color: "#2f56a6", border: "#a8c0f0", borderStyle: "dotted" };
    }
    return { background: "#fff9e0", color: "#8a5a00", border: "#e5ca72", borderStyle: "dotted" };
  }
  if (text === "Short Paper" || text === "Demo" || text === "Industry" || text === "Extended Abstract") {
    return { background: "#eef2f6", color: "#475569", border: "#94a3b8", borderStyle: "dotted" };
  }

  // Custom downgraded reference ranks (B*, C*) (dashed border)
  if (text.startsWith("B* |")) {
    return { background: "#eef4ff", color: "#2f56a6", border: "#93b4ec", borderStyle: "dashed" };
  }
  if (text.startsWith("C* |")) {
    return { background: "#fff9e0", color: "#8a5a00", border: "#e5ca72", borderStyle: "dashed" };
  }

  // Strict non-main display ("None · ...")
  if (text.startsWith("None ·")) {
    return { background: "#edf0f4", color: "#4b5563", border: "#cbd5e1", borderStyle: "solid" };
  }

  if (text === "Preprint" || text.startsWith("Preprint |")) {
    return { background: "#edf0f4", color: "#52616b", border: "#d4dae2", borderStyle: "solid" };
  }
  if (text.startsWith("CCF None |")) {
    return { background: "#f1e5f6", color: "#7a2c8f", border: "#e0c8e8", borderStyle: "solid" };
  }
  return { background: "#f4e8e8", color: "#9b2c2c", border: "#e8c9c9", borderStyle: "solid" };
}

export function formatCCFBadgeTiers(display: string): {
  wide: string;
  medium: string;
  narrow: string;
} {
  const official = display.match(/^CCF ([ABC]|T[123])(?:\s*\|\s*(.+))?$/);
  if (official) {
    const rank = official[1];
    const venue = official[2];
    return {
      wide: display,
      medium: venue ? `${rank} · ${venue}` : rank,
      narrow: rank,
    };
  }

  const nonMain = display.match(/^([ABC]-[A-Z]+)\s*\|\s*(.+)$/);
  if (nonMain) {
    return {
      wide: display,
      medium: `${nonMain[1]} · ${nonMain[2]}`,
      narrow: nonMain[1],
    };
  }

  const downgraded = display.match(/^([BC]\*)\s*\|\s*(.+?)(?:\s+(?:Findings|Workshop|Short Paper|Demo|Industry|Extended Abstract))?$/);
  if (downgraded) {
    return {
      wide: display,
      medium: `${downgraded[1]} · ${downgraded[2]}`,
      narrow: downgraded[1],
    };
  }

  if (display.startsWith("None · ")) {
    const shortPart = display.match(/^None · (Findings|Workshop|Short Paper|Demo|Industry|Extended Abstract)/);
    const code = shortPart
      ? Object.values(trackMeta).find((m) => m.label === shortPart[1])?.shortLabel || shortPart[1]
      : "";
    return {
      wide: display,
      medium: code ? `None · ${code}` : "None",
      narrow: "无",
    };
  }

  if (display.startsWith("CCF None | ")) {
    const venue = display.slice("CCF None | ".length);
    return {
      wide: display,
      medium: `None · ${venue}`,
      narrow: "无",
    };
  }

  if (display.startsWith("Preprint | ")) {
    return {
      wide: display,
      medium: display.slice("Preprint | ".length),
      narrow: "Pre",
    };
  }
  if (display === "Preprint") {
    return { wide: display, medium: display, narrow: "Pre" };
  }
  if (display === "Unknown") {
    return { wide: display, medium: display, narrow: "?" };
  }
  if (display === "Workshop") {
    return { wide: display, medium: "Workshop", narrow: "W" };
  }
  if (display === "Findings") {
    return { wide: display, medium: "Findings", narrow: "F" };
  }
  if (display === "Extended Abstract") {
    return { wide: display, medium: "Ext. Abs.", narrow: "EA" };
  }
  return { wide: display, medium: display, narrow: display };
}

function ensureColumnBadgeStyles(doc: Document): void {
  if (typeof doc.getElementById !== "function" || doc.getElementById(BADGE_STYLE_ID)) return;
  const target = doc.head || doc.documentElement;
  if (!target || typeof doc.createElement !== "function") return;
  const style = doc.createElement("style");
  style.id = BADGE_STYLE_ID;
  style.textContent = `
    .ccf-badge-container {
      container-type: inline-size;
      display: inline-block;
      width: 100%;
      min-width: 0;
      vertical-align: middle;
    }
    .ccf-badge-container .ccf-badge {
      padding: 2px 7px;
    }
    .ccf-badge-container .ccf-tier-med,
    .ccf-badge-container .ccf-tier-narrow {
      display: none;
    }
    @container (max-width: 112px) {
      .ccf-badge-container .ccf-badge { padding: 2px 5px; }
      .ccf-badge-container .ccf-tier-wide { display: none; }
      .ccf-badge-container .ccf-tier-med { display: inline; }
    }
    @container (max-width: 68px) {
      .ccf-badge-container .ccf-badge { padding: 1px 3px; font-size: 0.92em; }
      .ccf-badge-container .ccf-tier-med { display: none; }
      .ccf-badge-container .ccf-tier-narrow { display: inline; }
    }
  `;
  target.appendChild(style);
}

export async function registerCCFColumn() {
  return Zotero.ItemTreeManager.registerColumns({
    pluginID: config.addonID,
    dataKey,
    label: "CCF",
    width: "130",
    zoteroPersist: ["width", "hidden", "sortDirection"],
    dataProvider: (item: Zotero.Item) => {
      try {
        if (
          !item ||
          (typeof item.isRegularItem === "function" && !item.isRegularItem()) ||
          item.isAttachment?.() ||
          item.isNote?.()
        ) return "";
        return formatColumnDataForState(getColumnDisplayState(item));
      } catch (error) {
        ztoolkit.log("CCF column dataProvider failed", error);
        return formatColumnDataForState({
          itemKey: `${item.libraryID}:${item.id}`,
          status: "unknown",
          source: "auto",
          confidence: 0,
          updatedAt: new Date().toISOString(),
        });
      }
    },
    renderCell: (
      index: number,
      data: string,
      column: any,
      isFirstColumn: boolean,
      doc: Document,
    ) => {
      ensureColumnBadgeStyles(doc);
      const cellData = unpackColumnData(data);
      const cell = doc.createElement("span");
      cell.className = `cell ${column.className}`;
      cell.title = cellData.title || "";
      cell.style.overflow = "hidden";
      cell.style.textOverflow = "ellipsis";
      cell.style.whiteSpace = "nowrap";
      cell.style.minWidth = "0";

      if (!cellData.display) return cell;
      cell.setAttribute?.("aria-label", cellData.display);

      const container = doc.createElement("span");
      container.className = "ccf-badge-container";
      container.style.display = "inline-block";
      container.style.width = "100%";
      container.style.minWidth = "0";
      container.style.verticalAlign = "middle";

      const hasParentConflict = cellData.title.includes("冲突提示：");
      const baseColors = getBadgeColors(cellData.display);
      const colors = hasParentConflict
        ? { background: "#fff7ed", color: "#9a3412", border: "#fdba74", borderStyle: "dashed" as const }
        : baseColors;
      const tiers = formatCCFBadgeTiers(cellData.display);
      const badge = doc.createElement("span");
      badge.className = "ccf-badge";
      badge.style.display = "inline-block";
      badge.style.maxWidth = "100%";
      badge.style.minWidth = "0";
      badge.style.boxSizing = "border-box";
      badge.style.border = `1px ${colors.borderStyle} ${colors.border}`;
      badge.style.borderRadius = "6px";
      badge.style.backgroundColor = colors.background;
      badge.style.color = colors.color;
      badge.style.fontWeight = "650";
      badge.style.lineHeight = "1.3";
      badge.style.whiteSpace = "nowrap";
      badge.style.overflow = "hidden";
      badge.style.textOverflow = "ellipsis";
      badge.style.verticalAlign = "middle";

      const wideSpan = doc.createElement("span");
      wideSpan.className = "ccf-tier-wide";
      wideSpan.textContent = tiers.wide;
      const medSpan = doc.createElement("span");
      medSpan.className = "ccf-tier-med";
      medSpan.textContent = tiers.medium;
      const narrowSpan = doc.createElement("span");
      narrowSpan.className = "ccf-tier-narrow";
      narrowSpan.textContent = tiers.narrow;

      badge.appendChild(wideSpan);
      badge.appendChild(medSpan);
      badge.appendChild(narrowSpan);
      container.appendChild(badge);
      cell.appendChild(container);
      return cell;
    },
  });
}
