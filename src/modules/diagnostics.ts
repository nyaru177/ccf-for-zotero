import { formatColumnDataForState, unpackColumnData } from "./column";
import { getCatalogVersion, matchCandidates } from "./matcher";
import { formatNonCcfVenueText } from "./nonCcfAliases";
import { getColumnDisplayState } from "./rankService";
import { getCachedRankState } from "./storage";
import { ItemRankState, MatchResult, VenueCandidate } from "./types";
import { resolveVenueCandidates } from "./venueResolver";

const inspectedFields = [
  "title",
  "publicationTitle",
  "proceedingsTitle",
  "conferenceName",
  "journalAbbreviation",
  "seriesTitle",
  "DOI",
  "url",
  "archiveID",
  "repository",
  "libraryCatalog",
  "extra",
];

export interface ItemDiagnostics {
  itemType: string;
  fields: Array<{ field: string; value: string }>;
  candidates: VenueCandidate[];
  isPreprint: boolean;
  result: MatchResult;
  cachedState?: ItemRankState;
  columnState: ItemRankState;
}

function getField(item: Zotero.Item, field: string): string {
  try {
    const value = item.getField(field);
    return typeof value === "string" ? value.trim() : "";
  } catch {
    return "";
  }
}

function formatConfidence(result: MatchResult): string {
  if (typeof result.confidence !== "number") return "n/a";
  return `${Math.round(result.confidence * 100)}%`;
}

function formatEvidence(result: MatchResult): string[] {
  const lines: string[] = [];
  if (result.matchedField) lines.push(`命中字段：${result.matchedField}`);
  if (result.matchedValue) lines.push(`命中线索：${result.matchedValue}`);
  if (result.matchMethod) lines.push(`匹配规则：${result.matchMethod}`);
  return lines;
}

function formatResult(result: MatchResult): string {
  if (result.status === "matched") {
    const venueLabel = result.abbr || result.fullName || result.venueText;
    const header = venueLabel
      ? `结果：CCF ${result.rank} | ${venueLabel}`
      : `结果：CCF ${result.rank}`;
    return [
      header,
      `全称：${result.fullName || "n/a"}`,
      `分类：${result.category || "n/a"}`,
      ...(result.secondaryCatalog ? [`另见目录：${result.secondaryCatalog}`] : []),
      `来源文本：${result.venueText || "n/a"}`,
      ...formatEvidence(result),
      `置信度：${formatConfidence(result)}`,
    ].join("\n");
  }

  if (result.status === "none" && result.trackType && result.trackType !== "main") {
    const display = unpackColumnData(
      formatColumnDataForState({
        ...result,
        itemKey: "diagnostics",
        updatedAt: new Date().toISOString(),
      }),
    ).display;
    const venueText = result.venueText || "n/a";
    return [
      `结果：${display}`,
      ...(result.conflictReason === "parent-conflict" && result.candidateNames?.length
        ? [`冲突提示：主会线索不一致（${result.candidateNames.join(" vs ")}），已回退为仅标记类型`]
        : [
            ...(result.parentAbbr ? [`关联主会：${result.parentAbbr}${result.parentFullName && result.parentFullName !== result.parentAbbr ? `（${result.parentFullName}）` : ""}`] : []),
            ...(result.parentRank ? [`主会等级：CCF ${result.parentRank}`] : []),
          ]),
      `论文类型：${result.trackType}`,
      "目录状态：不计入 CCF 正式目录",
      `来源文本：${venueText}`,
      ...(result.evidence?.length ? [`识别依据：${result.evidence.join("；")}`] : []),
      ...formatEvidence(result),
      `置信度：${formatConfidence(result)}`,
    ].join("\n");
  }

  if (result.status === "none") {
    const venueText = result.venueText || "n/a";
    return [
      `结果：CCF None | ${formatNonCcfVenueText(venueText)}`,
      `来源文本：${venueText}`,
      ...formatEvidence(result),
      `置信度：${formatConfidence(result)}`,
    ].join("\n");
  }

  if (result.status === "preprint") {
    return [
      result.venueText ? `结果：Preprint | ${result.venueText}` : "结果：Preprint",
      ...(result.venueText ? [`来源文本：${result.venueText}`] : []),
      ...formatEvidence(result),
      `置信度：${formatConfidence(result)}`,
    ].join("\n");
  }

  return [
    "结果：Unknown",
    ...formatEvidence(result),
    `置信度：${formatConfidence(result)}`,
  ].join("\n");
}

function explainResult(diagnostics: ItemDiagnostics): string {
  if (diagnostics.result.status === "unknown") {
    if (diagnostics.candidates.length === 0) {
      return "原因：没有读取到可用的 publication/proceedings/conference/journal venue 字段；如果只有 DOI/URL，当前离线规则也无法推出 venue。";
    }
    return "原因：读取到了候选 venue，但没有足够证据匹配到 CCF 目录。";
  }

  if (diagnostics.result.status === "none") {
    return "原因：候选 venue 未命中当前本地 CCF 目录（2026 国际 A/B/C + 2025 高质量期刊 T1/T2/T3），或被 Findings/Companion/Extended Abstracts/Workshop 等严格规则保留为 CCF None。";
  }

  if (diagnostics.result.status === "preprint") {
    return "原因：检测到预印本条目类型或预印本平台线索。";
  }

  if (diagnostics.result.rank?.startsWith("T")) {
    return "原因：候选 venue 命中本地 CCF 2025 计算领域高质量科技期刊目录。";
  }

  return "原因：候选 venue 命中本地 CCF 2026 推荐国际学术会议和期刊目录。";
}

export function getItemDiagnostics(item: Zotero.Item): ItemDiagnostics {
  const resolution = resolveVenueCandidates(item);
  return {
    itemType: item.itemType,
    fields: inspectedFields
      .map((field) => ({ field, value: getField(item, field) }))
      .filter((entry) => entry.value),
    candidates: resolution.candidates,
    isPreprint: resolution.isPreprint,
    result: matchCandidates(resolution.candidates, resolution.isPreprint, resolution),
    cachedState: getCachedRankState(item),
    columnState: getColumnDisplayState(item),
  };
}

function formatState(state: ItemRankState): string {
  const display = unpackColumnData(formatColumnDataForState(state)).display;
  return `${display || "空白"}（${state.status}，来源 ${state.source}，目录版本 ${state.catalogVersion || "未知"}）`;
}

export function formatItemDiagnostics(item: Zotero.Item): string {
  const diagnostics = getItemDiagnostics(item);
  const lines = [
    "CCF 识别诊断",
    "",
    `Item type：${diagnostics.itemType || "n/a"}`,
    "",
    "读取字段：",
  ];

  if (diagnostics.fields.length) {
    for (const entry of diagnostics.fields) {
      lines.push(`- ${entry.field}: ${entry.value}`);
    }
  } else {
    lines.push("- 未读取到关键字段");
  }

  lines.push("", "候选 venue：");
  if (diagnostics.candidates.length) {
    diagnostics.candidates.forEach((candidate, index) => {
      const kind = candidate.kindHint ? `, ${candidate.kindHint}` : "";
      const context = candidate.context ? `, context=${candidate.context}` : "";
      lines.push(
        `${index + 1}. [${candidate.field}${kind}${context}] ${candidate.value}`,
      );
    });
  } else {
    lines.push("- 无候选 venue");
  }

  const { cachedState, columnState, result } = diagnostics;
  lines.push(
    "",
    `当前缓存状态：${cachedState ? formatState(cachedState) : "无缓存"}`,
    `当前列显示：${formatState(columnState)}`,
    "",
    `即时重算（来源 ${result.source}，目录版本 ${getCatalogVersion()}）`,
    "最终判定：",
    formatResult(result),
  );
  lines.push("", explainResult(diagnostics));
  const freshState = { ...result, itemKey: columnState.itemKey, updatedAt: columnState.updatedAt };
  const displayed = unpackColumnData(formatColumnDataForState(columnState)).display;
  const recomputed = unpackColumnData(formatColumnDataForState(freshState)).display;
  if (columnState.status !== result.status || displayed !== recomputed) {
    lines.push("", "提示：当前列显示与即时重算结果不一致。");
  }

  return lines.join("\n");
}
