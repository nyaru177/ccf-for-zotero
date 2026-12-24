import ccfData from "../data/ccf-2026.json";
import highQualityJournalData from "../data/ccf-high-quality-journals-2025.json";
import { getPreprintPlatform, isFormalVenueCandidate } from "./venueResolver";
import {
  CCFDataFile,
  CCFKind,
  CCFVenue,
  MatchResult,
  VenueCandidate,
  VenueResolution,
  VenueTrackType,
} from "./types";

interface SearchableAlias {
  normalizedText: string;
  normalizedAbbr: string;
  isCjk: boolean;
  regex?: RegExp;
}

interface IndexedVenue {
  venue: CCFVenue;
  normalizedFullName: string;
  fullNameWordCount: number;
  fullNameParentheticals: Set<string>;
  aliases: string[];
  compactAliases: Set<string>;
  searchableAliases: SearchableAlias[];
  meaningfulTokens: Set<string>;
  strictMarkers: Set<string>;
  indexedJournalType?: string;
  secondaryCatalogLabel?: string;
}

interface CandidateFeatures {
  candidate: string;
  normalizedCandidate: string;
  candidateAbbr: string;
  tokens: Set<string>;
  journalType?: string;
  strictMarkers: Set<string>;
}

type NonMainTrackType = Exclude<VenueTrackType, "main" | "unknown">;

type LookupOutcome =
  | { kind: "match"; result: MatchResult; tier: number }
  | { kind: "ambiguous"; candidates: CCFVenue[]; venueText: string };

const internationalData = ccfData as CCFDataFile;
const chineseJournalData = highQualityJournalData as CCFDataFile;
const data: CCFDataFile = {
  version: `${internationalData.version}+${chineseJournalData.version}`,
  updateDate: chineseJournalData.updateDate,
  source: `${internationalData.source}; ${chineseJournalData.source}`,
  venues: [...internationalData.venues, ...chineseJournalData.venues],
};
const MATCHER_VERSION = "0.2.8-venue-evidence";
const MAX_LOOKUP_CACHE_SIZE = 2048;

const journalTypes = /\b(journal|transactions|letters|annals|bulletin|magazine)\b/;

const genericTokens = new Set([
  "acm",
  "and",
  "annual",
  "association",
  "computer",
  "conference",
  "ieee",
  "international",
  "journal",
  "meeting",
  "on",
  "of",
  "proceedings",
  "symposium",
  "the",
  "transactions",
  "workshop",
]);

const tokenExpansions: Record<string, string> = {
  adv: "advanced",
  anal: "analysis",
  artif: "artificial",
  autom: "automation",
  bioinform: "bioinformatics",
  biomed: "biomedicine",
  comput: "computational",
  conf: "conference",
  cybern: "cybernetics",
  digit: "digital",
  electr: "electrical",
  eng: "engineering",
  int: "international",
  intell: "intelligence",
  lang: "language",
  linguist: "linguistics",
  mach: "machine",
  proc: "processing",
  robot: "robotics",
  secur: "security",
  softw: "software",
  syst: "systems",
  technol: "technology",
  trans: "transactions",
};

const trackPriority: NonMainTrackType[] = [
  "findings",
  "workshop",
  "extended",
  "demo",
  "industry",
  "short",
];

const trackLabels: Record<NonMainTrackType, string> = {
  findings: "Findings",
  workshop: "Workshop",
  extended: "Extended Abstract",
  demo: "Demo",
  industry: "Industry",
  short: "Short Paper",
};

const workshopParentMap: Record<string, string> = {
  CVPRW: "CVPR",
  ICCVW: "ICCV",
  ECCVW: "ECCV",
  WACVW: "WACV",
  AAAIW: "AAAI",
  ICMLW: "ICML",
  NEURIPSW: "NeurIPS",
  NIPSW: "NeurIPS",
  ACLW: "ACL",
  EMNLPW: "EMNLP",
  NAACLW: "NAACL",
  EACLW: "EACL",
  COLINGW: "COLING",
};

const FIELD_RANK: Record<string, number> = {
  proceedingsTitle: 50,
  conferenceName: 50,
  publicationTitle: 50,
  journalAbbreviation: 45,
  seriesTitle: 40,
  extra: 35,
  "identifier:acl-anthology": 32,
  identifier: 30,
  "identifier:doi-prefix": 20,
  title: 5,
};

function getFieldPriority(field: string): number {
  if (field in FIELD_RANK) return FIELD_RANK[field];
  if (field.endsWith(":abbr")) {
    const base = field.slice(0, -5);
    return (FIELD_RANK[base] || 20) - 8;
  }
  return 15;
}

function expandVenueTokens(value: string): string {
  return value
    .split(" ")
    .map((token) => tokenExpansions[token] || token)
    .join(" ");
}

function normalizeText(value: string): string {
  const normalized = value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/\b([a-z]+)\s*['’]\d{2,4}\b/g, "$1")
    .replace(/[“”"'’`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9+/\-\s\u4e00-\u9fff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return expandVenueTokens(normalized);
}

function normalizeAbbr(value: string): string {
  return value
    .toUpperCase()
    .replace(/[“”"'’`]/g, "")
    .replace(/[^A-Z0-9+/\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripYearOnly(value: string): string {
  return value
    .replace(/^\d{4}\s+/, "")
    .replace(/\s+20\d{2}\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripBoilerplate(value: string): string {
  return value
    .replace(/^proceedings of (the )?/i, "")
    .replace(/^proc\.? of (the )?/i, "")
    .replace(/^in:\s*/i, "")
    .replace(/^\d{4}\s+/, "")
    .replace(/\s*\(.*?\)\s*$/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const nonMainConfPattern =
  "(?:cvpr|iccv|eccv|wacv|aaai|icml|neurips|nips|acl|emnlp|naacl|eacl|coling)";
const workshopTokenRe = new RegExp(
  `(?:^|[^a-z0-9])(?:${nonMainConfPattern}(?:[-_]?\\d{4})?[-_]?w\\d*|${nonMainConfPattern}w[-_]?\\d{4})(?=$|[^a-z0-9])`,
  "i",
);

export function detectTrackType(value: string): NonMainTrackType | undefined {
  if (!value) return undefined;
  const normalized = normalizeText(value);
  if (/\bfindings\b/.test(normalized)) return "findings";
  if (/\bworkshops?\b/.test(normalized) || workshopTokenRe.test(value)) {
    return "workshop";
  }
  if (/\b(?:extended abstracts?|companion|adjunct)\b/.test(normalized)) {
    return "extended";
  }
  if (/\b(?:system demonstrations?|demonstrations? track|demo(?: track| papers?| session)?)\b/.test(normalized)) {
    return "demo";
  }
  if (/\bindustr(?:y|ial) track\b/.test(normalized)) {
    return "industry";
  }
  if (/\bshort (?:papers?|track)\b/.test(normalized)) {
    return "short";
  }
  return undefined;
}

function getStrictNonMainMarkers(value: string): Set<string> {
  const normalized = normalizeText(value);
  const markers = new Set<string>();
  if (/\bfindings\b/.test(normalized)) markers.add("findings");
  if (/\bworkshops?\b/.test(normalized) || workshopTokenRe.test(value)) {
    markers.add("workshop");
  }
  if (/\bcompanion\b/.test(normalized)) markers.add("companion");
  if (/\bextended abstracts?\b/.test(normalized)) markers.add("extended");
  if (/\badjunct\b/.test(normalized)) markers.add("extended");
  if (/\b(?:system demonstrations?|demonstrations? track|demo(?: track| papers?| session)?)\b/.test(normalized)) {
    markers.add("demo");
  }
  if (/\bindustr(?:y|ial) track\b/.test(normalized)) markers.add("industry");
  if (/\bshort (?:papers?|track)\b/.test(normalized)) markers.add("short");
  return markers;
}

function extractExplicitAbbrs(value: string): string[] {
  const candidates = new Set<string>();

  for (const match of value.matchAll(/\(([A-Za-z][A-Za-z0-9+/-]{1,})\)/g)) {
    candidates.add(normalizeAbbr(match[1]));
  }

  const trailing = value.match(/,\s*([A-Za-z][A-Za-z0-9+/-]{1,})\s*$/);
  if (trailing?.[1]) {
    candidates.add(normalizeAbbr(trailing[1]));
  }

  return [...candidates].filter(Boolean);
}

function indexedVenueAllowsStrictMarkers(
  candidateMarkers: Set<string>,
  indexed: IndexedVenue,
): boolean {
  if (candidateMarkers.size === 0) return true;
  for (const marker of candidateMarkers) {
    if (!indexed.strictMarkers.has(marker)) return false;
  }
  return true;
}

function candidateExplicitlyRejectsVenue(
  candidate: string,
  normalized: string,
  abbrCompact: string,
  indexed: IndexedVenue,
): boolean {
  const venueAbbr = indexed.venue.abbr;

  if (
    venueAbbr === "ICMI" &&
    /\bcomputing and machine intelligence\b/.test(normalized)
  ) {
    return true;
  }

  if (venueAbbr === "ICRA" && /\bicrai\b/i.test(candidate)) {
    return true;
  }

  if (
    venueAbbr === "TSE" &&
    (/\bvfast\b/.test(normalized) ||
      /\bsoftware engineering and methodology\b/.test(normalized))
  ) {
    return true;
  }

  if (
    venueAbbr === "JBI" &&
    /\bcomputing and biomedical informatics\b/.test(normalized)
  ) {
    return true;
  }

  if (venueAbbr === "TOPS" && /\bieee security and privacy\b/.test(normalized)) {
    return true;
  }

  return Boolean(venueAbbr === "ICRA" && abbrCompact === "ICRAI");
}

function explicitAbbrSupportsVenue(
  explicitAbbrs: string[],
  indexed: IndexedVenue,
): boolean {
  if (explicitAbbrs.length === 0) return true;
  return explicitAbbrs.some((abbr) => {
    const compact = abbr.replace(/\s+/g, "");
    return (
      indexed.compactAliases.has(compact) ||
      indexed.fullNameParentheticals.has(compact)
    );
  });
}

function tokenizeMeaningful(value: string): Set<string> {
  return new Set(
    normalizeText(value)
      .split(" ")
      .filter((token) => token.length >= 3 && !genericTokens.has(token)),
  );
}

function containsCjk(value: string): boolean {
  return /[\u4e00-\u9fff]/.test(value);
}

function generateAliases(venue: CCFVenue): string[] {
  const aliases = new Set<string>();
  const rawAliases = [venue.abbr, venue.fullName, ...(venue.aliases || [])];

  for (const alias of rawAliases) {
    const normalized = normalizeText(alias);
    if (normalized) {
      aliases.add(normalized);
      if (!containsCjk(normalized)) {
        aliases.add(normalized.replace(/\s+/g, ""));
      }
    }

    const abbr = normalizeAbbr(alias);
    if (!abbr) continue;
    aliases.add(abbr);
    aliases.add(abbr.replace(/\s+/g, ""));

    const prefixPattern = /^(INTERNATIONAL|IEEE|ACM|THE)\s+/;
    let stripped = abbr;
    while (prefixPattern.test(stripped)) {
      stripped = stripped.replace(prefixPattern, "").trim();
      if (stripped.length >= 2) {
        aliases.add(stripped);
        aliases.add(stripped.replace(/\s+/g, ""));
      }
    }
  }

  // Common community shorthand that differs from the official CCF abbreviation.
  if (venue.abbr === "SIGKDD") {
    aliases.add("KDD");
  }

  return [...aliases].filter(Boolean);
}

function buildSearchableAliases(aliases: string[]): SearchableAlias[] {
  const seen = new Set<string>();
  const result: SearchableAlias[] = [];
  for (const alias of aliases) {
    const normalizedText = normalizeText(alias);
    const normalizedAbbr = normalizeAbbr(alias);
    const key = `${normalizedText}|${normalizedAbbr}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const isCjk = containsCjk(normalizedText);
    let regex: RegExp | undefined;
    if (!isCjk && normalizedText && alias.length >= 4) {
      const escaped = normalizedText
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\s+/g, "\\s+");
      regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i");
    }
    result.push({ normalizedText, normalizedAbbr, isCjk, regex });
  }
  return result;
}

function buildIndex() {
  const chineseByFullName = new Map<string, CCFVenue>();
  for (const venue of chineseJournalData.venues) {
    chineseByFullName.set(normalizeText(venue.fullName), venue);
  }
  const intlByFullName = new Map<string, CCFVenue>();
  for (const venue of internationalData.venues) {
    intlByFullName.set(normalizeText(venue.fullName), venue);
  }

  const indexed: IndexedVenue[] = data.venues.map((venue) => {
    const normalizedFullName = normalizeText(venue.fullName);
    const aliases = generateAliases(venue);
    const fullNameParentheticals = new Set<string>();
    for (const match of venue.fullName.matchAll(/\(([A-Za-z][A-Za-z0-9+/-]{1,})\)/g)) {
      fullNameParentheticals.add(normalizeAbbr(match[1]).replace(/\s+/g, ""));
    }
    const strictMarkers = new Set<string>();
    for (const value of [venue.fullName, ...(venue.aliases || [])]) {
      for (const marker of getStrictNonMainMarkers(value)) {
        strictMarkers.add(marker);
      }
    }
    const isHighQuality = venue.rank.startsWith("T");
    let secondaryCatalogLabel: string | undefined;
    if (!isHighQuality) {
      const alt = chineseByFullName.get(normalizedFullName);
      if (alt) secondaryCatalogLabel = `2025 高质量期刊 ${alt.rank}`;
    } else {
      const alt = intlByFullName.get(normalizedFullName);
      if (alt) secondaryCatalogLabel = `2026 国际目录 ${alt.rank}`;
    }

    return {
      venue,
      normalizedFullName,
      fullNameWordCount: normalizedFullName.split(" ").filter(Boolean).length,
      fullNameParentheticals,
      aliases,
      compactAliases: new Set(aliases.map((alias) => alias.replace(/\s+/g, ""))),
      searchableAliases: buildSearchableAliases(aliases),
      meaningfulTokens: tokenizeMeaningful(venue.fullName),
      strictMarkers,
      indexedJournalType: normalizedFullName.match(journalTypes)?.[0],
      secondaryCatalogLabel,
    };
  });

  const aliasMap = new Map<string, IndexedVenue[]>();
  const fullNameMap = new Map<string, IndexedVenue[]>();

  for (const entry of indexed) {
    const fullEntries = fullNameMap.get(entry.normalizedFullName) || [];
    fullEntries.push(entry);
    fullNameMap.set(entry.normalizedFullName, fullEntries);

    for (const alias of entry.aliases) {
      const entries = aliasMap.get(alias) || [];
      entries.push(entry);
      aliasMap.set(alias, entries);
    }
  }

  return { indexed, aliasMap, fullNameMap };
}

const index = buildIndex();
const ambiguousBareAbbrs = new Set(["AI"]);
const lookupCache = new Map<string, LookupOutcome | null>();

function buildCandidateFeatures(candidate: string): CandidateFeatures {
  const normalizedCandidate = normalizeText(candidate);
  const candidateAbbr = normalizeAbbr(candidate);
  return {
    candidate,
    normalizedCandidate,
    candidateAbbr,
    tokens: tokenizeMeaningful(candidate),
    journalType: normalizedCandidate.match(journalTypes)?.[0],
    strictMarkers: getStrictNonMainMarkers(candidate),
  };
}

function deriveCanonicalVenueQueries(value: string, allowNonMain = false): string[] {
  const queries = new Set<string>();
  const normalized = normalizeText(value);
  const abbr = normalizeAbbr(value);

  if (!allowNonMain && getStrictNonMainMarkers(value).size > 0) {
    return [];
  }

  if (
    /\b(ACM\s+)?WEB\s+CONFERENCE\b/.test(abbr) ||
    /\bTHE\s+WEB\s+CONFERENCE\b/.test(abbr) ||
    /\bWWW\s+20\d{2}\b/.test(abbr)
  ) {
    queries.add("WWW");
    queries.add("International World Wide Web Conference");
  }

  if (/\bINFOCOM\b/.test(abbr) && /\b(IEEE|PROC|PROCEEDINGS)\b/.test(abbr)) {
    queries.add("INFOCOM");
  }

  if (/\bcomputer vision and pattern recognition\b/.test(normalized)) {
    queries.add("CVPR");
  }

  if (/\bchi conference on human factors\b/.test(normalized)) {
    queries.add("CHI");
  }

  const mentionsNaacl =
    /\bnorth american chapter\b/.test(normalized) ||
    /\bnations of the americas chapter\b/.test(normalized);
  const mentionsAclOrg =
    /\bassociation\b/.test(normalized) ||
    /\bcomputational linguistics\b/.test(normalized);
  if (mentionsNaacl && mentionsAclOrg) {
    queries.add("NAACL");
  } else if (
    /\bempirical methods in natural language processing\b/.test(normalized)
  ) {
    queries.add("EMNLP");
  } else if (
    /\bannual meeting of the association for computational linguistics\b/.test(normalized)
  ) {
    queries.add("ACL");
  }

  return [...queries].filter((query) => query !== value);
}

function scoreVenue(
  features: CandidateFeatures,
  indexed: IndexedVenue,
  explicitAbbrs: string[],
  kindHint?: CCFKind,
): number {
  const abbrCompact = features.candidateAbbr.replace(/\s+/g, "");
  if (
    !explicitAbbrSupportsVenue(explicitAbbrs, indexed) ||
    candidateExplicitlyRejectsVenue(
      features.candidate,
      features.normalizedCandidate,
      abbrCompact,
      indexed,
    )
  ) {
    return 0;
  }

  let score = 0;
  const kindMismatch = Boolean(kindHint && indexed.venue.kind !== kindHint);
  const safeFullNameContainment = indexed.meaningfulTokens.size >= 3;
  const requiredTokenOverlap =
    indexed.meaningfulTokens.size === 2 && indexed.fullNameWordCount >= 4
      ? indexed.meaningfulTokens.size
      : 3;
  const broadMatchAllowed =
    !kindMismatch &&
    indexedVenueAllowsStrictMarkers(features.strictMarkers, indexed);

  if (kindHint && indexed.venue.kind === kindHint) {
    score += 120;
  }

  if (!kindMismatch && features.normalizedCandidate === indexed.normalizedFullName) {
    score += 1000;
  } else if (
    broadMatchAllowed &&
    safeFullNameContainment &&
    features.normalizedCandidate.includes(indexed.normalizedFullName)
  ) {
    score += 820;
  }

  for (const alias of indexed.searchableAliases) {
    if (!kindMismatch && features.candidateAbbr === alias.normalizedAbbr) {
      score += 950;
    } else if (broadMatchAllowed && alias.normalizedText) {
      if (alias.isCjk) {
        if (features.normalizedCandidate === alias.normalizedText) {
          score += 650;
        }
      } else if (
        alias.regex &&
        features.normalizedCandidate.includes(alias.normalizedText) &&
        alias.regex.test(features.normalizedCandidate)
      ) {
        score += 650;
      }
    }
  }

  let overlap = 0;
  for (const token of features.tokens) {
    if (indexed.meaningfulTokens.has(token)) {
      overlap += 1;
    }
  }
  const conflictingJournalType =
    indexed.venue.kind === "journal" &&
    features.journalType &&
    features.journalType !== indexed.indexedJournalType &&
    (indexed.indexedJournalType || features.journalType !== "journal");
  if (broadMatchAllowed && !conflictingJournalType && overlap >= requiredTokenOverlap) {
    const precision = overlap / Math.max(features.tokens.size, 1);
    const recall = overlap / Math.max(indexed.meaningfulTokens.size, 1);
    const f1 = (2 * precision * recall) / Math.max(precision + recall, 0.01);
    const base =
      indexed.meaningfulTokens.size === 2 && indexed.fullNameWordCount >= 4
        ? 550
        : 500;
    score += Math.round(base + f1 * 200);
  }

  return score;
}

type PickResult =
  | { kind: "one"; entry: IndexedVenue }
  | { kind: "ambiguous"; entries: IndexedVenue[] }
  | undefined;

function dedupeEquivalentEntries(entries: IndexedVenue[]): IndexedVenue[] {
  const seen = new Set<string>();
  const unique: IndexedVenue[] = [];
  for (const entry of entries) {
    const key = `${entry.venue.kind}|${entry.venue.rank}|${entry.normalizedFullName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

function pickBest(
  entries: IndexedVenue[],
  features: CandidateFeatures,
  explicitAbbrs: string[],
  kindHint?: CCFKind,
  allowBypassExplicitAbbr = false,
  fullContext?: string,
): PickResult {
  if (!entries.length) return undefined;
  const abbrCompact = features.candidateAbbr.replace(/\s+/g, "");
  const compatibleEntries = kindHint
    ? entries.filter((entry) => entry.venue.kind === kindHint)
    : entries;
  const allowedEntries = dedupeEquivalentEntries(
    compatibleEntries.filter(
      (entry) =>
        indexedVenueAllowsStrictMarkers(features.strictMarkers, entry) &&
        !candidateExplicitlyRejectsVenue(
          features.candidate,
          features.normalizedCandidate,
          abbrCompact,
          entry,
        ) &&
        (allowBypassExplicitAbbr || explicitAbbrSupportsVenue(explicitAbbrs, entry)),
    ),
  );
  if (allowedEntries.length === 0) return undefined;
  if (allowedEntries.length === 1) return { kind: "one", entry: allowedEntries[0] };

  const scored = allowedEntries
    .map((entry) => ({
      entry,
      score: scoreVenue(features, entry, allowBypassExplicitAbbr ? [] : explicitAbbrs, kindHint),
    }))
    .sort((a, b) => b.score - a.score);

  // When two entries share the exact same normalized full name across the two CCF catalogs
  // (international A/B/C vs high-quality journal T1/T2/T3), keep the international entry as
  // primary and expose the high-quality tier via `secondaryCatalog`.
  const exactFullSameName = allowedEntries.filter(
    (entry) => entry.normalizedFullName === features.normalizedCandidate,
  );
  if (exactFullSameName.length === 2) {
    const intl = exactFullSameName.find((e) => !e.venue.rank.startsWith("T"));
    const hq = exactFullSameName.find((e) => e.venue.rank.startsWith("T"));
    if (intl && hq) return { kind: "one", entry: intl };
  }

  const topScore = scored[0].score;
  let tied = scored.filter((item) => item.score === topScore).map((item) => item.entry);
  if (tied.length === 1) return { kind: "one", entry: tied[0] };

  // Prefer conference over journal only when kindHint is unspecified and there is a cross-kind tie
  // (e.g. findVenue("WWW") -> WWW conference A rather than World Wide Web journal B).
  if (!kindHint) {
    const confEntries = tied.filter((entry) => entry.venue.kind === "conference");
    const journalEntries = tied.filter((entry) => entry.venue.kind === "journal");
    if (confEntries.length === 1 && journalEntries.length > 0) {
      return { kind: "one", entry: confEntries[0] };
    }
    if (confEntries.length > 1 && journalEntries.length > 0) {
      tied = confEntries;
    }
  }

  // If fullContext is provided, use it to break same-kind ties.
  if (fullContext) {
    const ctxFeatures = buildCandidateFeatures(fullContext);
    const ctxScored = tied
      .map((entry) => ({
        entry,
        score: scoreVenue(ctxFeatures, entry, [], kindHint),
      }))
      .sort((a, b) => b.score - a.score);
    if (ctxScored.length >= 2 && ctxScored[0].score > ctxScored[1].score) {
      return { kind: "one", entry: ctxScored[0].entry };
    }
  }

  return { kind: "ambiguous", entries: tied };
}

function toLookupOutcome(
  picked: PickResult,
  venueText: string,
  confidence: number,
  matchMethod: string,
  tier: number,
): LookupOutcome | undefined {
  if (!picked) return undefined;
  if (picked.kind === "ambiguous") {
    return {
      kind: "ambiguous",
      candidates: picked.entries.map((item) => item.venue),
      venueText,
    };
  }
  return {
    kind: "match",
    result: toMatchResult(picked.entry, venueText, confidence, matchMethod),
    tier,
  };
}

function lookupVenueUncached(
  value: string,
  kindHint?: CCFKind,
  fullContext?: string,
): LookupOutcome | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const explicitAbbrs = extractExplicitAbbrs(trimmed);

  // Step 1: Try exact unstripped full-name lookup FIRST so venues like
  // "Proceedings of the IEEE" or "IEEE Transactions on Very Large Scale Integration (VLSI) Systems"
  // are never damaged by boilerplate/parenthetical stripping.
  const rawFeatures = buildCandidateFeatures(trimmed);
  const rawFullEntries = index.fullNameMap.get(rawFeatures.normalizedCandidate);
  if (rawFullEntries?.length) {
    const outcome = toLookupOutcome(
      pickBest(rawFullEntries, rawFeatures, explicitAbbrs, kindHint, true, fullContext),
      trimmed,
      1,
      "精确全称匹配",
      100,
    );
    if (outcome) return outcome;
  }

  const yearStripped = stripYearOnly(trimmed);
  if (yearStripped && yearStripped !== trimmed) {
    const yearFeatures = buildCandidateFeatures(yearStripped);
    const yearFullEntries = index.fullNameMap.get(yearFeatures.normalizedCandidate);
    if (yearFullEntries?.length) {
      const outcome = toLookupOutcome(
        pickBest(yearFullEntries, yearFeatures, explicitAbbrs, kindHint, true, fullContext),
        trimmed,
        0.99,
        "精确全称匹配",
        99,
      );
      if (outcome) return outcome;
    }
  }

  const stripped = stripBoilerplate(trimmed);
  if (!stripped) return undefined;

  const queries = [stripped, ...deriveCanonicalVenueQueries(stripped)];
  for (let queryIndex = 0; queryIndex < queries.length; queryIndex++) {
    const query = queries[queryIndex];
    const outcome = lookupVenueFromQuery(
      query,
      explicitAbbrs,
      kindHint,
      stripped,
      queryIndex > 0,
      fullContext,
    );
    if (outcome) return outcome;
  }

  return undefined;
}

function lookupVenueFromQuery(
  query: string,
  explicitAbbrs: string[],
  kindHint: CCFKind | undefined,
  venueText: string,
  isCanonical: boolean,
  fullContext?: string,
): LookupOutcome | undefined {
  const stripped = stripBoilerplate(query);
  if (!stripped) return undefined;

  const features = buildCandidateFeatures(stripped);
  const normalized = features.normalizedCandidate;
  const abbr = features.candidateAbbr;

  const exactFull = toLookupOutcome(
    pickBest(index.fullNameMap.get(normalized) || [], features, explicitAbbrs, kindHint, false, fullContext),
    venueText,
    0.98,
    "精确全称匹配",
    isCanonical ? 93 : 98,
  );
  if (exactFull) return exactFull;

  if (abbr) {
    const exactAlias = toLookupOutcome(
      pickBest(index.aliasMap.get(abbr) || [], features, explicitAbbrs, kindHint, false, fullContext),
      venueText,
      1,
      "精确简称/别名匹配",
      isCanonical ? 92 : 97,
    );
    if (exactAlias) return exactAlias;

    const compactAlias = toLookupOutcome(
      pickBest(
        index.aliasMap.get(abbr.replace(/\s+/g, "")) || [],
        features,
        explicitAbbrs,
        kindHint,
        false,
        fullContext,
      ),
      venueText,
      0.98,
      "紧凑简称/别名匹配",
      isCanonical ? 90 : 95,
    );
    if (compactAlias) return compactAlias;
  }

  const exactTextAlias = toLookupOutcome(
    pickBest(index.aliasMap.get(normalized) || [], features, explicitAbbrs, kindHint, false, fullContext),
    venueText,
    0.98,
    "精确文本别名匹配",
    isCanonical ? 89 : 94,
  );
  if (exactTextAlias) return exactTextAlias;

  const leadingToken = stripped.match(/^([A-Za-z][A-Za-z0-9+/-]{1,})\b/);
  if (leadingToken) {
    const token = normalizeAbbr(leadingToken[1]);
    const leadingAlias = toLookupOutcome(
      pickBest(index.aliasMap.get(token) || [], features, explicitAbbrs, kindHint, false, fullContext),
      venueText,
      0.92,
      "开头简称匹配",
      75,
    );
    if (leadingAlias) return leadingAlias;
  }

  let bestScore = 0;
  let bestEntries: IndexedVenue[] = [];
  for (const entry of index.indexed) {
    const score = scoreVenue(features, entry, explicitAbbrs, kindHint);
    if (score > bestScore) {
      bestScore = score;
      bestEntries = [entry];
    } else if (score === bestScore && score >= 780) {
      bestEntries.push(entry);
    }
  }

  if (bestScore >= 780 && bestEntries.length > 0) {
    const uniqueBest = dedupeEquivalentEntries(bestEntries);
    if (uniqueBest.length === 1) {
      return {
        kind: "match",
        result: toMatchResult(
          uniqueBest[0],
          venueText,
          Math.min(bestScore / 1000, 0.9),
          "受限模糊匹配",
        ),
        tier: 50,
      };
    }
    return {
      kind: "ambiguous",
      candidates: uniqueBest.map((item) => item.venue),
      venueText,
    };
  }

  return undefined;
}

function cloneOutcome(outcome: LookupOutcome | undefined): LookupOutcome | undefined {
  if (!outcome) return undefined;
  if (outcome.kind === "ambiguous") {
    return { ...outcome, candidates: [...outcome.candidates] };
  }
  return {
    ...outcome,
    result: {
      ...outcome.result,
      evidence: outcome.result.evidence ? [...outcome.result.evidence] : undefined,
    },
  };
}

function lookupVenueCached(
  value: string,
  kindHint?: CCFKind,
  fullContext?: string,
): LookupOutcome | undefined {
  if (fullContext) {
    return lookupVenueUncached(value, kindHint, fullContext);
  }
  const cacheKey = `${kindHint || ""}\0${value}`;
  if (lookupCache.has(cacheKey)) {
    return cloneOutcome(lookupCache.get(cacheKey) || undefined);
  }
  const outcome = lookupVenueUncached(value, kindHint);
  if (lookupCache.size >= MAX_LOOKUP_CACHE_SIZE) {
    const oldestKey = lookupCache.keys().next().value;
    if (oldestKey !== undefined) lookupCache.delete(oldestKey);
  }
  lookupCache.set(cacheKey, outcome || null);
  return cloneOutcome(outcome);
}

export function findVenue(
  value: string,
  kindHint?: CCFKind,
): MatchResult | undefined {
  const outcome = lookupVenueCached(value, kindHint);
  return outcome?.kind === "match" ? outcome.result : undefined;
}

function findStrictOfficialVenue(
  value: string,
  trackType: NonMainTrackType,
  kindHint?: CCFKind,
): MatchResult | undefined {
  const outcome = lookupVenueCached(value, kindHint);
  if (outcome?.kind !== "match") return undefined;
  const fullName = outcome.result.fullName || "";
  const entry = index.fullNameMap.get(normalizeText(fullName))?.[0];
  if (entry && entry.strictMarkers.has(trackType)) {
    return outcome.result;
  }
  return undefined;
}

function lookupExactConference(raw: string): CCFVenue | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const abbr = normalizeAbbr(trimmed);
  const compact = abbr.replace(/\s+/g, "");
  const normalized = normalizeText(trimmed);

  // Known workshop-suffix shortcuts (e.g. CVPRW -> CVPR)
  const mappedParent = workshopParentMap[compact];
  if (mappedParent) {
    const mapped = lookupExactConference(mappedParent);
    if (mapped) return mapped;
  }

  const features = buildCandidateFeatures(trimmed);
  const tryEntries = (entries?: IndexedVenue[], bypassAbbr = false): CCFVenue | undefined => {
    if (!entries?.length) return undefined;
    const picked = pickBest(entries, features, extractExplicitAbbrs(trimmed), "conference", bypassAbbr);
    if (picked?.kind === "one" && ["A", "B", "C"].includes(picked.entry.venue.rank)) {
      return picked.entry.venue;
    }
    return undefined;
  };

  return (
    tryEntries(index.fullNameMap.get(normalized), true) ||
    tryEntries(index.aliasMap.get(abbr)) ||
    tryEntries(index.aliasMap.get(compact)) ||
    tryEntries(index.aliasMap.get(normalized))
  );
}

function extractParentConferenceQueries(value: string): string[] {
  const queries: string[] = [];
  const trimmed = value.trim();
  if (!trimmed) return queries;

  // 1. Findings of (the )?Association for Computational Linguistics: ACL 2024
  const findingsAcl = trimmed.match(
    /findings of (?:the )?association for computational linguistics\s*[:\-–—]\s*([A-Za-z][A-Za-z0-9+/-]*)/i,
  );
  if (findingsAcl?.[1]) queries.push(findingsAcl[1]);
  else if (/^findings of acl\b/i.test(trimmed)) queries.push("ACL");

  // 1b. Short anchored form: "Findings ACL 2024" / "Findings EMNLP" (whitelisted ACL family only)
  const findingsShort = trimmed.match(
    /^findings\s+(acl|emnlp|naacl|eacl|coling)(?:\s+20\d{2})?$/i,
  );
  if (findingsShort?.[1]) queries.push(findingsShort[1].toUpperCase());

  // 2. Findings of <CONF>
  const findingsGeneric = trimmed.match(/^findings of (?:the )?(.+)$/i);
  if (findingsGeneric?.[1]) {
    queries.push(findingsGeneric[1].replace(/\b20\d{2}\b/g, "").trim());
  }

  // 3. Explicit workshop acronym tokens including hyphen/underscore forms (CVPRW, CVPR-W, content_CVPRW_2020, ICCVW)
  const wsMatchRe = new RegExp(
    `(?:^|[^A-Za-z0-9])(${nonMainConfPattern})(?:[-_]?\\d{4})?[-_]?w\\d*(?=$|[^A-Za-z0-9])`,
    "gi",
  );
  for (const match of trimmed.matchAll(wsMatchRe)) {
    const key = `${match[1].toUpperCase()}W`;
    if (workshopParentMap[key]) queries.push(workshopParentMap[key]);
  }
  const wsYearRe = new RegExp(
    `(?:^|[^A-Za-z0-9])(${nonMainConfPattern})w[-_]?\\d{4}(?=$|[^A-Za-z0-9])`,
    "gi",
  );
  for (const match of trimmed.matchAll(wsYearRe)) {
    const key = `${match[1].toUpperCase()}W`;
    if (workshopParentMap[key]) queries.push(workshopParentMap[key]);
  }

  // 4. Parenthetical abbreviations inside non-main strings (e.g. ... (CVPR) Workshops)
  for (const abbr of extractExplicitAbbrs(trimmed)) {
    queries.push(abbr);
    const compact = abbr.replace(/\s+/g, "");
    if (workshopParentMap[compact]) queries.push(workshopParentMap[compact]);
  }

  // 5. "at <CONF>" or "@ <CONF>"
  const atMatch = trimmed.match(/\b(?:at|co-?located with|held with|@)\s+(?:the\s+)?([^,;]+?)(?:\s+20\d{2})?(?:[.,;]|$)/i);
  if (atMatch?.[1]) queries.push(atMatch[1].trim());

  // 6. Strip non-main track phrases and try exact/canonical conference matching only.
  const cleaned = trimmed
    .replace(/^proceedings of (?:the )?/i, "")
    .replace(/^proc\.? of (?:the )?/i, "")
    .replace(/^(?:companion|adjunct)(?: proceedings)? of (?:the )?/i, "")
    .replace(/^(?:the )?extended abstracts? of (?:the )?/i, "")
    .replace(/^findings of (?:the )?/i, "")
    .replace(/^\d{4}\s+/, "")
    .replace(/\b(?:workshops?|companion|adjunct|extended abstracts?|system demonstrations?|demonstrations? track|demo(?: track| papers?| session)?|industr(?:y|ial) track|short (?:papers?|track))\b/gi, " ")
    .replace(/\s*\(.*?\)\s*/g, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned) {
    queries.push(cleaned);
    for (const canonical of deriveCanonicalVenueQueries(cleaned, true)) {
      queries.push(canonical);
    }
    const leading = cleaned.match(/^([A-Za-z][A-Za-z0-9+/-]{1,})\b/);
    if (leading?.[1]) queries.push(leading[1]);
  }

  return [...new Set(queries.filter(Boolean))];
}

function resolveParentConference(candidates: VenueCandidate[]): {
  parent?: CCFVenue;
  conflictParents?: CCFVenue[];
} {
  const ordered = [...candidates].sort(
    (a, b) => getFieldPriority(b.field) - getFieldPriority(a.field),
  );
  const found = new Map<string, CCFVenue>();
  const record = (venue?: CCFVenue) => {
    if (!venue) return;
    const key = normalizeText(venue.fullName);
    if (!found.has(key)) found.set(key, venue);
  };

  for (const candidate of ordered) {
    if (candidate.field === "title") continue;
    // Skip derived ":abbr" sub-candidates whose parent field already carries the real venue string
    // (avoid double-counting or extracting an unrelated token from a non-main context).
    if (candidate.field.endsWith(":abbr")) continue;

    if (!detectTrackType(candidate.value)) {
      const exact = lookupExactConference(candidate.value);
      if (exact) {
        record(exact);
        continue;
      }
    }

    for (const query of extractParentConferenceQueries(candidate.value)) {
      const exact = lookupExactConference(query);
      if (exact) {
        record(exact);
        break;
      }
    }
  }

  const uniqueParents = [...found.values()];
  if (uniqueParents.length === 1) return { parent: uniqueParents[0] };
  if (uniqueParents.length > 1) return { conflictParents: uniqueParents };
  return {};
}

function pickItemTrackType(candidates: VenueCandidate[]): NonMainTrackType | undefined {
  const detected = new Set<NonMainTrackType>();
  for (const candidate of candidates) {
    if (candidate.field === "title") continue;
    const marker = detectTrackType(candidate.value) || (candidate.context ? detectTrackType(candidate.context) : undefined);
    if (marker) detected.add(marker);
  }
  return trackPriority.find((track) => detected.has(track));
}

function collectEvidence(candidates: VenueCandidate[]): string[] {
  const items: string[] = [];
  for (const candidate of candidates) {
    if (candidate.field === "title") continue;
    const value = candidate.value.trim();
    if (!value) continue;
    const entry =
      candidate.field === "identifier:acl-anthology"
        ? `${value} (ACL Anthology DOI)`
        : value;
    if (!items.includes(entry)) {
      items.push(entry);
    }
    if (items.length >= 4) break;
  }
  return items;
}

export function matchCandidates(
  candidates: VenueCandidate[],
  isPreprint: boolean,
  resolution?: Pick<VenueResolution, "itemType" | "preprintPlatform">,
): MatchResult {
  const venueCandidates = candidates.filter(
    (candidate) => !getPreprintPlatform(candidate.context || candidate.value),
  );
  const formalVenue = venueCandidates.find(isFormalVenueCandidate);
  const nonTitleCandidates = venueCandidates.filter((c) => c.field !== "title");

  // Cross-field non-main detection: inspect all non-title candidates first so
  // conferenceName="ACL" or "CVPR" can never override proceedingsTitle="Findings ..." or "CVPR Workshops".
  const itemTrackType = pickItemTrackType(nonTitleCandidates);
  if (itemTrackType) {
    // Rule A: Independent CCF-listed Workshop (e.g. HotSec) always keeps its official rank.
    for (const candidate of nonTitleCandidates) {
      const independent = findStrictOfficialVenue(
        candidate.value,
        itemTrackType,
        candidate.kindHint,
      );
      if (independent) {
        return {
          ...independent,
          matchedField: candidate.field,
          matchedValue: candidate.value,
          matchMethod: describeCandidateMatch(candidate, independent.matchMethod),
          evidence: collectEvidence(nonTitleCandidates),
        };
      }
    }

    // Rule B: Block official A/B/C rank inheritance and record structured parent conference info.
    const { parent, conflictParents } = resolveParentConference(nonTitleCandidates);
    const primaryNonMain =
      nonTitleCandidates.find((c) => detectTrackType(c.value) === itemTrackType) ||
      nonTitleCandidates.find((c) => c.field === "proceedingsTitle") ||
      formalVenue ||
      nonTitleCandidates[0];
    const venueText = primaryNonMain?.value || trackLabels[itemTrackType];
    const label = trackLabels[itemTrackType];
    if (conflictParents?.length) {
      const names = conflictParents.map((p) => p.abbr || p.fullName).join(" vs ");
      return {
        status: "none",
        source: "auto",
        venueText,
        trackType: itemTrackType,
        conflictReason: "parent-conflict",
        candidateNames: conflictParents.map((p) => `${p.abbr || p.fullName} (CCF ${p.rank})`),
        matchedField: primaryNonMain?.field,
        matchedValue: primaryNonMain?.value,
        confidence: 0.4,
        matchMethod: `非主会论文（${label}），主会线索存在冲突（${names}），已回退为仅标记类型`,
        evidence: collectEvidence(nonTitleCandidates),
      };
    }
    return {
      status: "none",
      source: "auto",
      venueText,
      trackType: itemTrackType,
      parentRank: parent?.rank,
      parentAbbr: parent ? parent.abbr || parent.fullName : undefined,
      parentFullName: parent?.fullName,
      parentCategory: parent?.category,
      matchedField: primaryNonMain?.field,
      matchedValue: primaryNonMain?.value,
      confidence: parent ? 0.9 : 0.6,
      matchMethod: parent
        ? `非主会论文（${label}），关联主会 ${parent.abbr || parent.fullName}（CCF ${parent.rank}），不计入 CCF 正式目录`
        : `非主会论文（${label}），不计入 CCF 正式目录`,
      evidence: collectEvidence(nonTitleCandidates),
    };
  }

  // Evaluate eligible candidates and pick the strongest unambiguous match
  // (e.g. full conference name beats an ambiguous leading "FSE 2024").
  let bestMatch:
    | { candidate: VenueCandidate; result: MatchResult; score: number }
    | undefined;
  let firstAmbiguous:
    | { candidate: VenueCandidate; candidates: CCFVenue[]; venueText: string }
    | undefined;

  for (const candidate of venueCandidates) {
    if (
      candidate.field === "title" &&
      (isPreprint || formalVenue || resolution?.itemType === "journalArticle")
    ) {
      continue;
    }
    const outcome = lookupVenueCached(candidate.value, candidate.kindHint);
    if (!outcome) continue;

    if (outcome.kind === "ambiguous") {
      firstAmbiguous ??= {
        candidate,
        candidates: outcome.candidates,
        venueText: outcome.venueText,
      };
      continue;
    }

    const match = outcome.result;
    if (!candidateSupportsAmbiguousBareAbbr(candidate, match)) {
      continue;
    }
    if (
      candidate.context &&
      isAbbreviationCandidate(candidate.value) &&
      !contextSupportsMatch(match, candidate.context)
    ) {
      continue;
    }

    const totalScore = outcome.tier * 100 + getFieldPriority(candidate.field);
    if (!bestMatch || totalScore > bestMatch.score) {
      bestMatch = { candidate, result: match, score: totalScore };
    }
  }

  if (bestMatch) {
    const { candidate, result } = bestMatch;
    return {
      ...result,
      matchedField: candidate.field,
      matchedValue: candidate.value,
      matchMethod: describeCandidateMatch(candidate, result.matchMethod),
      evidence: [candidate.value, ...(result.evidence || [])].slice(0, 4),
    };
  }

  if (firstAmbiguous) {
    const names = firstAmbiguous.candidates
      .slice(0, 3)
      .map((c) => `${c.fullName} (${c.rank})`)
      .join(" / ");
    return {
      status: "none",
      source: "auto",
      venueText: firstAmbiguous.venueText,
      conflictReason: "ambiguous",
      candidateNames: firstAmbiguous.candidates.slice(0, 4).map((c) => `${c.fullName} (CCF ${c.rank})`),
      confidence: 0.4,
      matchedField: firstAmbiguous.candidate.field,
      matchedValue: firstAmbiguous.candidate.value,
      matchMethod: `简称存在多个 CCF 候选，需更多线索或手动确认：${names}`,
      evidence: firstAmbiguous.candidates.slice(0, 4).map((c) => `${c.fullName} (CCF ${c.rank})`),
    };
  }

  if (isPreprint && (!formalVenue || resolution?.itemType === "preprint")) {
    return {
      status: "preprint",
      source: "auto",
      venueText: resolution ? resolution.preprintPlatform : "arXiv",
      confidence: 1,
      matchMethod: "预印本信号",
    };
  }

  const firstVenue =
    formalVenue || venueCandidates.find((candidate) => candidate.value.trim());
  if (firstVenue) {
    return {
      status: "none",
      source: "auto",
      venueText: firstVenue.value,
      confidence: 0.5,
      matchedField: firstVenue.field,
      matchedValue: firstVenue.value,
      matchMethod: "有明确 venue，但未命中 CCF 目录",
    };
  }

  return {
    status: "unknown",
    source: "auto",
    confidence: 0,
    matchMethod: "没有足够 venue 线索",
  };
}

export function getVenueCount() {
  return data.venues.length;
}

export function getCatalogVersion() {
  return data.version;
}

export function getMatcherVersion() {
  return MATCHER_VERSION;
}

export function getVenues(): CCFVenue[] {
  return data.venues;
}

function toMatchResult(
  indexed: IndexedVenue,
  venueText: string,
  confidence: number,
  matchMethod: string,
): MatchResult {
  return {
    status: "matched",
    source: "auto",
    rank: indexed.venue.rank,
    officialRank: indexed.venue.rank,
    trackType: "main",
    abbr: indexed.venue.abbr,
    fullName: indexed.venue.fullName,
    category: indexed.venue.category,
    secondaryCatalog: indexed.secondaryCatalogLabel,
    venueText,
    confidence,
    matchMethod,
  };
}

function describeCandidateMatch(
  candidate: VenueCandidate,
  matcherMethod?: string,
): string {
  if (candidate.field === "identifier:acl-anthology") {
    return `ACL Anthology DOI/URL 线索 + ${matcherMethod || "本地匹配"}`;
  }
  if (candidate.field === "identifier:doi-prefix") {
    return `DOI 前缀线索 + ${matcherMethod || "本地匹配"}`;
  }
  if (candidate.field === "identifier") {
    return `URL/标识符线索 + ${matcherMethod || "本地匹配"}`;
  }
  if (candidate.field.endsWith(":abbr")) {
    return `字段中的显式简称 + ${matcherMethod || "本地匹配"}`;
  }
  if (candidate.field === "title") {
    return `标题括号简称 + ${matcherMethod || "本地匹配"}`;
  }
  if (candidate.field === "extra") {
    return `Extra 中的 venue 线索 + ${matcherMethod || "本地匹配"}`;
  }
  return `${candidate.field} 字段 + ${matcherMethod || "本地匹配"}`;
}

function isAbbreviationCandidate(value: string): boolean {
  const trimmed = value.trim();
  return /^[A-Za-z][A-Za-z0-9+/-]{1,15}$/.test(trimmed);
}

function contextSupportsMatch(match: MatchResult, context: string): boolean {
  if (match.status !== "matched" || !match.fullName) return true;

  const normalizedContext = normalizeText(context);
  const normalizedFullName = normalizeText(match.fullName);
  if (
    normalizedFullName &&
    match.fullName.split(/\s+/).length >= 3 &&
    normalizedContext.includes(normalizedFullName)
  ) {
    return true;
  }

  const contextTokens = tokenizeMeaningful(context);
  const fullTokens = tokenizeMeaningful(match.fullName);
  if (fullTokens.size === 0) return true;

  let overlap = 0;
  for (const token of fullTokens) {
    if (contextTokens.has(token)) overlap += 1;
  }

  const required = fullTokens.size <= 2 ? fullTokens.size : 2;
  return overlap >= required;
}

function candidateSupportsAmbiguousBareAbbr(
  candidate: VenueCandidate,
  match: MatchResult,
): boolean {
  if (match.status !== "matched" || !match.abbr || !match.fullName) return true;

  const candidateAbbr = normalizeAbbr(stripBoilerplate(candidate.value)).replace(
    /\s+/g,
    "",
  );
  if (!ambiguousBareAbbrs.has(match.abbr) || candidateAbbr !== match.abbr) {
    return true;
  }

  const normalizedCandidate = normalizeText(candidate.value);
  const normalizedFullName = normalizeText(match.fullName);
  if (normalizedCandidate === normalizedFullName) return true;

  const field = candidate.field.toLowerCase();
  const isJournalField =
    field === "publicationtitle" || field === "journalabbreviation";
  if (candidate.kindHint === "journal" && isJournalField) return true;

  const context = normalizeText(`${candidate.value} ${candidate.context || ""}`);
  return Boolean(normalizedFullName && context.includes(normalizedFullName));
}
