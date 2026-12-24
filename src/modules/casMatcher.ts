import {
  CASCatalog,
  CASJournal,
  CASMatchResult,
  JournalIdentityCandidate,
} from "./casTypes";
import { getCuratedAliasesForISSN } from "./casAbbreviations";
import {
  isCASApplicableItem,
  normalizeExactJournalTitle,
  normalizeISSN,
  normalizeJournalTitle,
  resolveJournalIdentityCandidates,
} from "./journalIdentity";

const CAS_MATCHER_VERSION = "0.2.8-cas-identity";

type JournalMap = Map<string, CASJournal[]>;

export interface CASIndex {
  catalog: CASCatalog;
  byISSN: JournalMap;
  byExactTitle: JournalMap;
  byExactAbbreviation: JournalMap;
  byNormalizedTitle: JournalMap;
}

function addToIndex(map: JournalMap, key: string | undefined, journal: CASJournal) {
  if (!key) return;
  const entries = map.get(key);
  if (!entries) map.set(key, [journal]);
  else if (!entries.includes(journal)) entries.push(journal);
}

export function buildCASIndex(catalog: CASCatalog): CASIndex {
  const byISSN: JournalMap = new Map();
  const byExactTitle: JournalMap = new Map();
  const byExactAbbreviation: JournalMap = new Map();
  const byNormalizedTitle: JournalMap = new Map();

  for (const journal of catalog.journals) {
    const validISSNs: string[] = [];
    for (const value of [...(journal.issn || []), ...(journal.eissn || [])]) {
      const normalized = normalizeISSN(value);
      if (normalized) {
        addToIndex(byISSN, normalized, journal);
        validISSNs.push(normalized);
      }
    }

    for (const title of [journal.title, journal.titleZh]) {
      if (title) addToIndex(byExactTitle, normalizeExactJournalTitle(title), journal);
    }
    if (journal.abbreviation) {
      addToIndex(byExactAbbreviation, normalizeExactJournalTitle(journal.abbreviation), journal);
    }
    for (const issn of validISSNs) {
      for (const alias of getCuratedAliasesForISSN(issn)) {
        addToIndex(byExactAbbreviation, normalizeExactJournalTitle(alias), journal);
      }
    }
    for (const title of [
      journal.title,
      journal.titleZh,
      journal.abbreviation,
      ...(journal.aliases || []),
    ]) {
      if (title) addToIndex(byNormalizedTitle, normalizeJournalTitle(title), journal);
    }
  }

  return { catalog, byISSN, byExactTitle, byExactAbbreviation, byNormalizedTitle };
}

export function getCASMatcherVersion(): string {
  return CAS_MATCHER_VERSION;
}

function toMatchedResult(
  index: CASIndex,
  journal: CASJournal,
  candidate: JournalIdentityCandidate,
  matchMethod: string,
  confidence: number,
  extra?: Pick<CASMatchResult, "conflictReason" | "candidateNames">,
): CASMatchResult {
  return {
    status: "matched",
    source: "auto",
    journalKey: journal.key,
    journalTitle: journal.title,
    abbreviation: journal.abbreviation,
    issn: [...(journal.issn || []), ...(journal.eissn || [])]
      .map((value) => normalizeISSN(value))
      .filter((value): value is string => Boolean(value)),
    majorPlacements: journal.majorPlacements,
    minorPlacements: journal.minorPlacements,
    isTop: journal.isTop,
    isWarned: journal.isWarned,
    venueText: candidate.value,
    matchedField: candidate.field,
    matchedValue: candidate.value,
    matchMethod,
    conflictReason: extra?.conflictReason,
    candidateNames: extra?.candidateNames,
    confidence,
    catalogVersion: index.catalog.version,
  };
}

function findConflictingTitleJournal(
  matched: CASJournal,
  titles: JournalIdentityCandidate[],
  index: CASIndex,
): CASJournal | undefined {
  for (const candidate of titles) {
    const exactKey = normalizeExactJournalTitle(candidate.value);
    if (!exactKey) continue;
    const exactMatches =
      index.byExactTitle.get(exactKey) ||
      index.byExactAbbreviation.get(exactKey);
    if (exactMatches?.length && !exactMatches.includes(matched)) {
      return exactMatches[0];
    }
  }
  return undefined;
}

function formatCandidateName(journal: CASJournal): string {
  const issn = journal.issn?.[0] || journal.eissn?.[0];
  return issn ? `${journal.title} (${issn})` : journal.title;
}

export function matchCASCandidates(
  candidates: JournalIdentityCandidate[],
  index: CASIndex,
): CASMatchResult {
  const identifiers = candidates.filter((candidate) => candidate.kind === "issn");
  const titles = candidates.filter((candidate) => candidate.kind !== "issn");
  const levels = [
    { map: index.byISSN, candidates: identifiers, normalize: normalizeISSN, method: "ISSN 精确匹配", confidence: 1 },
    { map: index.byExactTitle, candidates: titles, normalize: normalizeExactJournalTitle, method: "精确题名匹配", confidence: 0.96 },
    { map: index.byExactAbbreviation, candidates: titles, normalize: normalizeExactJournalTitle, method: "精确简称匹配", confidence: 0.94 },
    { map: index.byNormalizedTitle, candidates: titles, normalize: normalizeJournalTitle, method: "归一化题名/别名匹配", confidence: 0.9 },
  ];
  let possible: Set<CASJournal> | undefined;
  let strongest: {
    hits: Array<{ candidate: JournalIdentityCandidate; journals: CASJournal[] }>;
    method: string;
    confidence: number;
  } | undefined;
  for (const level of levels) {
    const hits = level.candidates.flatMap((candidate) => {
      const key = level.normalize(candidate.value);
      if (!key) return [];
      // Guard weak normalized title matches (level 4): do not let stripping "journal of"
      // collapse "Journal of Nature" / "Journal of Science" into single-word top journals.
      if (level.normalize === normalizeJournalTitle && !key.includes(" ")) {
        const exactWithoutThe = normalizeExactJournalTitle(candidate.value).replace(/^the\s+/, "");
        if (exactWithoutThe !== key) return [];
      }
      const journals = level.map.get(key);
      const eligible = journals?.filter((journal) => !possible || possible.has(journal));
      return eligible?.length ? [{ candidate, journals: eligible }] : [];
    });
    if (!hits.length) continue;
    strongest ??= { hits, method: level.method, confidence: level.confidence };

    const [first, ...others] = hits;
    const agreement = first.journals.filter((journal) =>
      others.every((hit) => hit.journals.includes(journal)),
    );
    if (agreement.length === 1) {
      const [journal] = agreement;
      const evidence = strongest.hits.find((hit) => hit.journals.includes(journal))!;
      const isISSN = strongest.method === "ISSN 精确匹配";
      if (isISSN) {
        const conflicting = findConflictingTitleJournal(journal, titles, index);
        if (conflicting) {
          return toMatchedResult(
            index,
            journal,
            evidence.candidate,
            `ISSN 精确匹配（与刊名 ${conflicting.title} 存在冲突）`,
            0.75,
            {
              conflictReason: "issn-title-conflict",
              candidateNames: [journal.title, conflicting.title],
            },
          );
        }
      }
      const method = isISSN
        ? strongest.method
        : `${evidence.candidate.field} ${strongest.method}`;
      return toMatchedResult(index, journal, evidence.candidate, method, strongest.confidence);
    }
    // Conflicting fields can be resolved by independent evidence at a lower
    // level, but never by the order of the journals in the snapshot.
    possible = new Set(agreement.length ? agreement : hits.flatMap((hit) => hit.journals));
  }

  const venue = titles[0] || (possible ? identifiers[0] : undefined);
  if (venue) {
    return {
      status: "not-listed",
      source: "auto",
      venueText: venue.value,
      matchedField: venue.field,
      matchedValue: venue.value,
      matchMethod: possible
        ? "命中多本期刊，现有线索无法唯一确认"
        : "已识别期刊身份，但未命中当前 CAS 快照",
      conflictReason: possible ? "ambiguous" : undefined,
      candidateNames: possible
        ? [...possible].slice(0, 4).map(formatCandidateName)
        : undefined,
      confidence: 0.5,
      catalogVersion: index.catalog.version,
    };
  }

  return {
    status: "unknown",
    source: "auto",
    matchMethod: "没有足够期刊身份线索",
    confidence: 0,
    catalogVersion: index.catalog.version,
  };
}

export function matchCASItem(
  item: Zotero.Item,
  index: CASIndex,
): CASMatchResult {
  if (!isCASApplicableItem(item)) {
    return {
      status: "not-applicable",
      source: "auto",
      matchMethod: "条目类型不适用 CAS 期刊分区",
      confidence: 1,
      catalogVersion: index.catalog.version,
    };
  }

  return matchCASCandidates(resolveJournalIdentityCandidates(item), index);
}
