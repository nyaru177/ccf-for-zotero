import { config } from "../../package.json";
import { getCASColumnDisplayState } from "./casService";
import { CASItemState, CASPlacement } from "./casTypes";

const dataKey = "ccfForZoteroCAS";
const sortDataSeparator = "\u001e";
const cellTitleSeparator = "\u001f";
const CAS_BADGE_STYLE_ID = "ccf-for-zotero-cas-column-styles";

function packCASColumnData(
  sortKey: string,
  display: string,
  title = display,
  meta = "",
): string {
  const cellData =
    title === display && !meta
      ? display
      : `${display}${cellTitleSeparator}${title}${meta ? `${cellTitleSeparator}${meta}` : ""}`;
  return `${sortKey}${sortDataSeparator}${cellData}`;
}

export function unpackCASColumnData(data: string): {
  sortKey: string;
  display: string;
  title: string;
  meta: string;
} {
  const [sortKey, cellData = ""] = data.includes(sortDataSeparator)
    ? data.split(sortDataSeparator)
    : ["900", data];
  const [display, title, meta] = cellData.split(cellTitleSeparator);
  return {
    sortKey,
    display: display || "",
    title: title || display || "",
    meta: meta || "",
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

function primaryPlacement(placements?: CASPlacement[]): CASPlacement | undefined {
  return placements?.[0];
}

function formatPlacement(placement?: CASPlacement): string | undefined {
  if (!placement) return undefined;
  return `${placement.category} ${placement.zone}区`;
}

function formatPlacementList(placements?: CASPlacement[]): string | undefined {
  if (!placements?.length) return undefined;
  return placements
    .slice(0, 2)
    .map((placement) => formatPlacement(placement))
    .filter(Boolean)
    .join("；");
}

function getDisplayName(state: CASItemState): string {
  return (
    state.abbreviation ||
    state.journalTitle ||
    state.venueText ||
    "Journal"
  );
}

function getSortKey(state: CASItemState, display: string): string {
  if (state.status === "ignored") return "990";
  if (state.status === "matched") {
    const placement = primaryPlacement(state.majorPlacements || state.minorPlacements);
    const zone = placement?.zone || 4;
    return `${String(zone).padStart(3, "0")}|${getDisplayName(state)}`;
  }
  if (state.status === "not-listed" && state.conflictReason === "ambiguous") {
    return `650|${display}`;
  }
  if (state.status === "not-listed") return `700|${display}`;
  if (state.status === "unknown") return `800|${display}`;
  if (state.status === "not-applicable") return `900|${display}`;
  if (state.status === "data-missing") return `950|${display}`;
  return `999|${display}`;
}

function buildCASTooltip(state: CASItemState, display: string): string {
  if (!display) return "";
  const lines = [display];
  if (state.conflictReason === "ambiguous") {
    lines.push("存在多本同名期刊，请补充 ISSN 或手动选择");
    if (state.candidateNames?.length) {
      lines.push(`候选：${state.candidateNames.join("；")}`);
    }
  } else if (state.conflictReason === "issn-title-conflict") {
    lines.push(
      `冲突提示：ISSN 与刊名指向不同期刊（${state.candidateNames?.join(" vs ") || ""}）`,
    );
  }
  const major = formatPlacementList(state.majorPlacements);
  const minor = formatPlacementList(state.minorPlacements);
  if (major) {
    lines.push(`大类：${major}${state.isTop ? " · Top" : ""}`);
  }
  if (minor) {
    lines.push(`小类：${minor}`);
  }
  if (state.isWarned) {
    lines.push("预警：是");
  }
  const source = state.matchedField
    ? `${state.matchedField}${state.matchMethod ? ` · ${state.matchMethod}` : ""}`
    : state.matchMethod;
  if (source) lines.push(`来源：${source}`);
  const updatedAt = formatTimestamp(state.updatedAt);
  if (updatedAt) lines.push(`更新：${updatedAt}`);
  return lines.slice(0, 6).join("\n");
}

export function formatCASColumnDataForState(state: CASItemState): string {
  let display = "";
  let title = "";
  let meta = "";

  if (state.status === "ignored") {
    return packCASColumnData(
      getSortKey(state, display),
      display,
      "已忽略（可在右键菜单恢复自动匹配）",
    );
  }

  if (state.status === "matched") {
    const placement = primaryPlacement(state.majorPlacements || state.minorPlacements);
    if (placement) {
      display = `CAS ${placement.zone}区 | ${getDisplayName(state)}`;
    } else {
      display = `CAS | ${getDisplayName(state)}`;
    }
    const flags: string[] = [];
    if (state.isTop) flags.push("top");
    if (state.conflictReason === "issn-title-conflict") flags.push("conflict");
    meta = flags.join(",");
  } else if (state.status === "not-listed" && state.conflictReason === "ambiguous") {
    display = `CAS 待确认 | ${state.venueText || "Journal"}`;
    meta = "ambiguous";
  } else if (state.status === "not-listed") {
    display = `CAS None | ${state.venueText || "Journal"}`;
  } else if (state.status === "not-applicable") {
    display = "N/A";
  } else if (state.status === "data-missing") {
    display = "CAS 数据未内置";
  } else {
    display = "Unknown";
  }

  title = buildCASTooltip(state, display);
  return packCASColumnData(getSortKey(state, display), display, title, meta);
}

interface CASBadgeStyle {
  background: string;
  color: string;
  border: string;
  borderStyle: "solid" | "dashed";
}

function getCASBadgeColors(text: string, hasConflict: boolean): CASBadgeStyle {
  if (text.startsWith("CAS 待确认 |") || text === "CAS 待确认") {
    return { background: "#fff7ed", color: "#9a3412", border: "#fdba74", borderStyle: "dashed" };
  }
  const borderStyle = hasConflict ? "dashed" : "solid";
  if (text.startsWith("CAS 1区 |")) {
    return { background: "#dcfce7", color: "#166534", border: hasConflict ? "#f59e0b" : "#bbf7d0", borderStyle };
  }
  if (text.startsWith("CAS 2区 |")) {
    return { background: "#e0f2fe", color: "#075985", border: hasConflict ? "#f59e0b" : "#bae6fd", borderStyle };
  }
  if (text.startsWith("CAS 3区 |")) {
    return { background: "#fef3c7", color: "#92400e", border: hasConflict ? "#f59e0b" : "#fde68a", borderStyle };
  }
  if (text.startsWith("CAS 4区 |")) {
    return { background: "#f3f4f6", color: "#374151", border: hasConflict ? "#f59e0b" : "#d1d5db", borderStyle };
  }
  if (text.startsWith("CAS None |")) {
    return { background: "#f1e5f6", color: "#7a2c8f", border: "#e0c8e8", borderStyle: "solid" };
  }
  if (text === "N/A") {
    return { background: "#edf0f4", color: "#52616b", border: "#d4dae2", borderStyle: "solid" };
  }
  if (text === "CAS 数据未内置") {
    return { background: "#fff7ed", color: "#9a3412", border: "#fed7aa", borderStyle: "solid" };
  }
  return { background: "#f4e8e8", color: "#9b2c2c", border: "#e8c9c9", borderStyle: "solid" };
}

export function formatCASBadgeTiers(
  display: string,
  isTop = false,
): { wide: string; medium: string; narrow: string } {
  const matched = display.match(/^CAS ([1-4]区)\s*\|\s*(.+)$/);
  if (matched) {
    return {
      wide: display,
      medium: isTop ? `${matched[1]} · Top` : `${matched[1]} · ${matched[2]}`,
      narrow: matched[1],
    };
  }
  if (display.startsWith("CAS 待确认 | ")) {
    return {
      wide: display,
      medium: "待确认",
      narrow: "待定",
    };
  }
  if (display.startsWith("CAS None | ")) {
    return {
      wide: display,
      medium: `None · ${display.slice("CAS None | ".length)}`,
      narrow: "无",
    };
  }
  if (display === "N/A") {
    return { wide: "N/A", medium: "N/A", narrow: "N/A" };
  }
  if (display === "CAS 数据未内置") {
    return { wide: display, medium: "无数据", narrow: "无数据" };
  }
  if (display === "Unknown") {
    return { wide: "Unknown", medium: "Unknown", narrow: "?" };
  }
  return { wide: display, medium: display, narrow: display };
}

function ensureCASColumnBadgeStyles(doc: Document): void {
  if (typeof doc.getElementById !== "function" || doc.getElementById(CAS_BADGE_STYLE_ID)) return;
  const target = doc.head || doc.documentElement;
  if (!target || typeof doc.createElement !== "function") return;
  const style = doc.createElement("style");
  style.id = CAS_BADGE_STYLE_ID;
  style.textContent = `
    .cas-badge-container {
      container-type: inline-size;
      display: inline-block;
      width: 100%;
      min-width: 0;
      vertical-align: middle;
    }
    .cas-badge-container .cas-badge {
      padding: 2px 7px;
    }
    .cas-badge-container .cas-tier-med,
    .cas-badge-container .cas-tier-narrow {
      display: none;
    }
    @container (max-width: 116px) {
      .cas-badge-container .cas-badge { padding: 2px 5px; }
      .cas-badge-container .cas-tier-wide { display: none; }
      .cas-badge-container .cas-tier-med { display: inline; }
    }
    @container (max-width: 68px) {
      .cas-badge-container .cas-badge { padding: 1px 3px; font-size: 0.92em; }
      .cas-badge-container .cas-tier-med { display: none; }
      .cas-badge-container .cas-tier-narrow { display: inline; }
    }
  `;
  target.appendChild(style);
}

export async function registerCASColumn() {
  return Zotero.ItemTreeManager.registerColumns({
    pluginID: config.addonID,
    dataKey,
    label: "CAS",
    width: "145",
    zoteroPersist: ["width", "hidden", "sortDirection"],
    dataProvider: (item: Zotero.Item) => {
      try {
        if (
          !item ||
          (typeof item.isRegularItem === "function" && !item.isRegularItem()) ||
          item.isAttachment?.() ||
          item.isNote?.()
        ) return "";
        return formatCASColumnDataForState(getCASColumnDisplayState(item));
      } catch (error) {
        ztoolkit.log("CAS column dataProvider failed", error);
        return formatCASColumnDataForState({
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
      ensureCASColumnBadgeStyles(doc);
      const cellData = unpackCASColumnData(data);
      const cell = doc.createElement("span");
      cell.className = `cell ${column.className}`;
      cell.title = cellData.title || "";
      cell.style.overflow = "hidden";
      cell.style.textOverflow = "ellipsis";
      cell.style.whiteSpace = "nowrap";
      cell.style.minWidth = "0";

      if (!cellData.display) return cell;
      cell.setAttribute?.("aria-label", cellData.display);

      const flags = new Set(cellData.meta ? cellData.meta.split(",") : []);
      const colors = getCASBadgeColors(cellData.display, flags.has("conflict"));
      const tiers = formatCASBadgeTiers(cellData.display, flags.has("top"));

      const container = doc.createElement("span");
      container.className = "cas-badge-container";
      container.style.display = "inline-block";
      container.style.width = "100%";
      container.style.minWidth = "0";
      container.style.verticalAlign = "middle";

      const badge = doc.createElement("span");
      badge.className = "cas-badge";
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
      wideSpan.className = "cas-tier-wide";
      wideSpan.textContent = tiers.wide;
      const medSpan = doc.createElement("span");
      medSpan.className = "cas-tier-med";
      medSpan.textContent = tiers.medium;
      const narrowSpan = doc.createElement("span");
      narrowSpan.className = "cas-tier-narrow";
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
