import { JournalIdentityCandidate } from "./casTypes";
import { getPreprintPlatform } from "./venueResolver";

const journalItemTypes = new Set(["journalArticle"]);

const journalIdentityFields = [
  "publicationTitle",
  "journalAbbreviation",
  "ISSN",
  "extra",
];

function getField(item: Zotero.Item, field: string): string {
  try {
    const value = item.getField(field);
    return typeof value === "string" ? value.trim() : "";
  } catch {
    return "";
  }
}

export function isValidISSNChecksum(value: string): boolean {
  const compact = value.replace(/[^0-9Xx]/g, "").toUpperCase();
  if (!/^[0-9]{7}[0-9X]$/.test(compact)) return false;
  let sum = 0;
  for (let index = 0; index < 8; index++) {
    const ch = compact[index];
    const digit = ch === "X" ? 10 : Number(ch);
    sum += (8 - index) * digit;
  }
  return sum % 11 === 0;
}

export function normalizeISSN(value: string): string | undefined {
  const compact = value.replace(/[^0-9Xx]/g, "").toUpperCase();
  if (!/^[0-9]{7}[0-9X]$/.test(compact)) return undefined;
  if (!isValidISSNChecksum(compact)) return undefined;
  return compact;
}

export function extractISSNs(value: string): string[] {
  const candidates =
    value.match(/(?<![A-Za-z0-9])[0-9]{4}[- \t]?[0-9]{3}[0-9Xx](?![A-Za-z0-9])/g) || [];
  return [
    ...new Set(
      candidates
        .map((candidate) => normalizeISSN(candidate))
        .filter((candidate): candidate is string => Boolean(candidate)),
    ),
  ];
}

function getExtraISSNs(extra: string): string[] {
  const values = extra.matchAll(/^[ \t]*(?:[ep]-?)?issn[ \t]*[:=][ \t]*(.+)$/gim);
  return [...new Set([...values].flatMap((match) => extractISSNs(match[1])))];
}

export function isCASApplicableItem(item: Zotero.Item): boolean {
  if (!journalItemTypes.has(item.itemType || "")) return false;
  if (!getPreprintPlatform(getField(item, "publicationTitle"))) return true;

  const abbreviation = getField(item, "journalAbbreviation");
  return Boolean(
    (abbreviation && !getPreprintPlatform(abbreviation)) ||
    extractISSNs(getField(item, "ISSN")).length ||
    getExtraISSNs(getField(item, "extra")).length,
  );
}

export function normalizeExactJournalTitle(value: string): string {
  return value
    .normalize("NFC")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}

export function normalizeJournalTitle(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/&/g, " and ")
    .replace(/\b(the|journal of)\b/gi, " ")
    .replace(/[^A-Za-z0-9\u4e00-\u9fff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function getJournalInputFingerprint(item: Zotero.Item): string {
  const payload = {
    itemType: item.itemType || "",
    fields: journalIdentityFields.map((field) => [
      field,
      getField(item, field).replace(/\s+/g, " ").trim(),
    ]),
  };
  let hash = 2166136261;
  const text = JSON.stringify(payload);
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `cas-v1:${(hash >>> 0).toString(36)}`;
}

export function resolveJournalIdentityCandidates(
  item: Zotero.Item,
): JournalIdentityCandidate[] {
  const candidates: JournalIdentityCandidate[] = [];
  const publicationTitle = getField(item, "publicationTitle");
  const journalAbbreviation = getField(item, "journalAbbreviation");
  const issn = getField(item, "ISSN");
  const extra = getField(item, "extra");

  const fieldISSNs = extractISSNs(issn);
  for (const value of fieldISSNs) {
    candidates.push({ field: "ISSN", value, kind: "issn" });
  }
  for (const value of getExtraISSNs(extra)) {
    if (!fieldISSNs.includes(value)) {
      candidates.push({ field: "extra", value, kind: "issn" });
    }
  }

  if (publicationTitle && !getPreprintPlatform(publicationTitle)) {
    candidates.push({
      field: "publicationTitle",
      value: publicationTitle,
      kind: "title",
    });
  }

  if (journalAbbreviation && !getPreprintPlatform(journalAbbreviation)) {
    candidates.push({
      field: "journalAbbreviation",
      value: journalAbbreviation,
      kind: "abbreviation",
    });
  }

  return candidates;
}
