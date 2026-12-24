import { CCFKind, VenueCandidate, VenueResolution } from "./types";

const inputFingerprintFields = [
  "title",
  "publicationTitle",
  "proceedingsTitle",
  "conferenceName",
  "journalAbbreviation",
  "seriesTitle",
  "DOI",
  "url",
  "extra",
  "archiveID",
  "repository",
  "libraryCatalog",
];

function getField(item: Zotero.Item, field: string): string {
  try {
    const value = item.getField(field);
    return typeof value === "string" ? value.trim() : "";
  } catch {
    return "";
  }
}

function addCandidate(
  candidates: VenueCandidate[],
  value: string,
  field: string,
  kindHint?: CCFKind,
  context?: string,
) {
  const trimmed = value.trim();
  if (!trimmed) return;
  if (
    candidates.some(
      (candidate) => candidate.value === trimmed && candidate.field === field,
    )
  ) {
    return;
  }
  candidates.push({ value: trimmed, field, kindHint, context });
}

const NON_MAIN_CONFERENCE_PATTERN =
  "(?:cvpr|iccv|eccv|wacv|aaai|icml|neurips|nips|acl|emnlp|naacl|eacl|coling)";

function hasWorkshopMarker(value: string): boolean {
  return (
    /(?:^|[^A-Za-z0-9])(?:workshops?|findings|companion|extended\s+abstracts?|adjunct)(?=$|[^A-Za-z0-9])/i.test(value) ||
    new RegExp(
      `(?:^|[^A-Za-z0-9])(?:${NON_MAIN_CONFERENCE_PATTERN}(?:[-_]?\\d{4})?[-_]?w\\d*|${NON_MAIN_CONFERENCE_PATTERN}w[-_]?\\d{4})(?=$|[^A-Za-z0-9])`,
      "i",
    ).test(value)
  );
}

function extractBracketAbbr(value: string): string[] {
  const matches = [...value.matchAll(/\(([A-Za-z][A-Za-z0-9+/-]{1,})\)/g)];
  return matches.map((match) => match[1]);
}

function extractTrailingAbbr(value: string): string[] {
  const matches = [
    ...value.matchAll(/,\s*([A-Za-z][A-Za-z0-9+/-]{1,})\s*$/g),
  ];
  return matches.map((match) => match[1]);
}

function addVenueField(
  candidates: VenueCandidate[],
  value: string,
  field: string,
  kindHint?: CCFKind,
) {
  const trimmed = value.trim();
  if (!trimmed) return;

  if (!hasWorkshopMarker(trimmed)) {
    for (const abbr of [
      ...extractBracketAbbr(trimmed),
      ...extractTrailingAbbr(trimmed),
    ]) {
      addCandidate(candidates, abbr, `${field}:abbr`, kindHint, trimmed);
    }
  }

  addCandidate(candidates, trimmed, field, kindHint);
}

function extractExtraVenues(extra: string): string[] {
  const venues: string[] = [];
  const pattern =
    /^\s*(venue|conference|journal|booktitle|proceedings|publication)\s*[:=]\s*(.+)$/i;
  for (const line of extra.split(/\r?\n/)) {
    const match = line.match(pattern);
    if (match?.[2]) venues.push(match[2]);
  }
  return venues;
}

const preprintPlatforms: Record<string, string> = {
  arxiv: "arXiv",
  biorxiv: "bioRxiv",
  medrxiv: "medRxiv",
  chemrxiv: "ChemRxiv",
  ssrn: "SSRN",
};

const formalVenueFields = new Set([
  "publicationTitle",
  "proceedingsTitle",
  "conferenceName",
  "journalAbbreviation",
  "seriesTitle",
  "extra",
]);

export function getPreprintPlatform(value: string): string | undefined {
  const name = value.trim().match(
    /^(arxiv|biorxiv|medrxiv|chemrxiv|ssrn)(?=$|\s+(?:preprints?|e-prints?|\d)|\s*[:.,(/\[])/i,
  )?.[1];
  return name && preprintPlatforms[name.toLowerCase()];
}

export function isFormalVenueCandidate(candidate: VenueCandidate): boolean {
  return formalVenueFields.has(candidate.field) && Boolean(candidate.value.trim()) &&
    !getPreprintPlatform(candidate.value);
}

function getPreprintSignal(value: string): string | undefined {
  const platform = value.match(/\b(arxiv|biorxiv|medrxiv|chemrxiv|ssrn)\b/i)?.[1];
  if (platform) return preprintPlatforms[platform.toLowerCase()];
  if (/\b10\.48550\//i.test(value)) return "arXiv";
  if (/\b10\.26434\//i.test(value)) return "ChemRxiv";
  if (/\b10\.2139\//i.test(value)) return "SSRN";
  if (/\b10\.1101\//i.test(value)) return "bioRxiv";
  return undefined;
}

function hasFormalIdentifier(item: Zotero.Item): boolean {
  const identifiers = [getField(item, "DOI"), getField(item, "url")];
  return identifiers.some((value) =>
    !getPreprintSignal(value) &&
    (/\b10\.\d{4,9}\/\S+/i.test(value) ||
      /^https?:\/\/(?:[^/]+\.)?(?:acm\.org|ieee\.org|springer\.com|nature\.com|sciencedirect\.com|wiley\.com|oup\.com|thecvf\.com|aclanthology\.org)\/\S/i.test(value)),
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function getItemInputFingerprint(item: Zotero.Item): string {
  const payload = {
    itemType: item.itemType || "",
    fields: inputFingerprintFields.map((field) => [
      field,
      getField(item, field).replace(/\s+/g, " ").trim(),
    ]),
  };
  return `v1:${stableHash(JSON.stringify(payload))}`;
}

function extractDoiVenuePrefix(value: string): string[] {
  const matches = [
    ...value.matchAll(/\b10\.1109\/([A-Za-z][A-Za-z0-9+_-]*)/gi),
  ];
  return matches
    .map((match) => match[1].replace(/[0-9].*$/, "").toUpperCase())
    .filter((prefix) => prefix.length >= 3);
}

function extractAclAnthologyHints(value: string): string[] {
  const hints: string[] = [];
  const matches = [
    ...value.matchAll(
      /\b(?:10\.18653\/v1\/)?(20\d{2})\.([a-z]+(?:-[a-z]+)*)\.\d+\b/gi,
    ),
  ];

  for (const match of matches) {
    const year = match[1];
    const code = match[2].toLowerCase();
    const findings = code.match(/^findings-(acl|emnlp|naacl|eacl|coling)$/);
    if (findings?.[1]) {
      hints.push(
        `Findings of the Association for Computational Linguistics: ${findings[1].toUpperCase()} ${year}`,
      );
      continue;
    }

    if (/^acl-(long|main)$/.test(code)) {
      hints.push("ACL");
    } else if (code === "acl-short") {
      hints.push("ACL Short Paper");
    } else if (/^acl-demos?$/.test(code)) {
      hints.push("ACL System Demonstrations");
    } else if (code === "acl-industry") {
      hints.push("ACL Industry Track");
    } else if (code === "emnlp-main") {
      hints.push("EMNLP");
    } else if (code === "emnlp-short") {
      hints.push("EMNLP Short Paper");
    } else if (/^emnlp-demos?$/.test(code)) {
      hints.push("EMNLP System Demonstrations");
    } else if (code === "emnlp-industry") {
      hints.push("EMNLP Industry Track");
    } else if (/^naacl-(long|main)$/.test(code)) {
      hints.push("NAACL");
    } else if (code === "naacl-short") {
      hints.push("NAACL Short Paper");
    } else if (/^naacl-demos?$/.test(code)) {
      hints.push("NAACL System Demonstrations");
    } else if (code === "naacl-industry") {
      hints.push("NAACL Industry Track");
    } else if (code === "coling-main") {
      hints.push("COLING");
    } else if (code === "coling-short") {
      hints.push("COLING Short Paper");
    } else if (/^coling-demos?$/.test(code)) {
      hints.push("COLING System Demonstrations");
    } else if (code === "coling-industry") {
      hints.push("COLING Industry Track");
    } else if (/^eacl-(long|main)$/.test(code)) {
      hints.push("EACL");
    } else if (code === "eacl-short") {
      hints.push("EACL Short Paper");
    } else if (/^eacl-demos?$/.test(code)) {
      hints.push("EACL System Demonstrations");
    } else if (code === "eacl-industry") {
      hints.push("EACL Industry Track");
    }
  }

  return unique(hints);
}

function getVenueContext(item: Zotero.Item): string {
  return [
    "conferenceName",
    "proceedingsTitle",
    "publicationTitle",
    "journalAbbreviation",
    "seriesTitle",
    "extra",
  ]
    .map((field) => getField(item, field))
    .filter(Boolean)
    .join(" ");
}

function addIdentifierHints(candidates: VenueCandidate[], item: Zotero.Item) {
  const identifierText = ["DOI", "url", "extra"]
    .map((field) => getField(item, field))
    .join(" ");
  const normalizedIdentifierText = identifierText.toLowerCase();
  const venueContext = getVenueContext(item);

  for (const hint of extractAclAnthologyHints(normalizedIdentifierText)) {
    addCandidate(candidates, hint, "identifier:acl-anthology", "conference");
  }

  const cvprWorkshopPattern =
    /(?:^|[^a-z0-9])(?:cvpr\d{4}w\d*|cvprw\d*|cvpr[-_](?:\d{4}[-_])?w\d*)(?=$|[^a-z0-9])/i;
  const iccvWorkshopPattern =
    /(?:^|[^a-z0-9])(?:iccv\d{4}w\d*|iccvw\d*|iccv[-_](?:\d{4}[-_])?w\d*)(?=$|[^a-z0-9])/i;
  const eccvWorkshopPattern =
    /(?:^|[^a-z0-9])(?:eccv\d{4}w\d*|eccvw\d*|eccv[-_](?:\d{4}[-_])?w\d*)(?=$|[^a-z0-9])/i;
  const wacvWorkshopPattern =
    /(?:^|[^a-z0-9])(?:wacv\d{4}w\d*|wacvw\d*|wacv[-_](?:\d{4}[-_])?w\d*)(?=$|[^a-z0-9])/i;

  const hasCVPRWorkshopSignal =
    cvprWorkshopPattern.test(normalizedIdentifierText) ||
    hasWorkshopMarker(venueContext);
  if (cvprWorkshopPattern.test(normalizedIdentifierText)) {
    addCandidate(candidates, "CVPR Workshops", "identifier", "conference");
  } else if (
    !hasCVPRWorkshopSignal &&
    /(?:^|[^a-z0-9])(?:cvpr\d{4}\/html|_cvpr_\d{4}_paper)(?=$|[^a-z0-9])/i.test(normalizedIdentifierText)
  ) {
    addCandidate(candidates, "CVPR", "identifier", "conference", venueContext);
  }
  if (iccvWorkshopPattern.test(normalizedIdentifierText)) {
    addCandidate(candidates, "ICCV Workshops", "identifier", "conference");
  }
  if (eccvWorkshopPattern.test(normalizedIdentifierText)) {
    addCandidate(candidates, "ECCV Workshops", "identifier", "conference");
  }
  if (wacvWorkshopPattern.test(normalizedIdentifierText)) {
    addCandidate(candidates, "WACV Workshops", "identifier", "conference");
  }

  for (const prefix of extractDoiVenuePrefix(identifierText)) {
    addCandidate(candidates, prefix, "identifier:doi-prefix");
  }
}

export function resolveVenueCandidates(item: Zotero.Item): VenueResolution {
  const candidates: VenueCandidate[] = [];
  const itemType = item.itemType;

  if (itemType === "conferencePaper") {
    addVenueField(
      candidates,
      getField(item, "proceedingsTitle"),
      "proceedingsTitle",
      "conference",
    );
    addVenueField(
      candidates,
      getField(item, "conferenceName"),
      "conferenceName",
      "conference",
    );
    addVenueField(
      candidates,
      getField(item, "publicationTitle"),
      "publicationTitle",
      "conference",
    );
    addVenueField(
      candidates,
      getField(item, "seriesTitle"),
      "seriesTitle",
      "conference",
    );
  } else if (itemType === "journalArticle") {
    addVenueField(
      candidates,
      getField(item, "publicationTitle"),
      "publicationTitle",
      "journal",
    );
    addVenueField(
      candidates,
      getField(item, "journalAbbreviation"),
      "journalAbbreviation",
      "journal",
    );
    addVenueField(
      candidates,
      getField(item, "seriesTitle"),
      "seriesTitle",
      "journal",
    );
  } else {
    addVenueField(
      candidates,
      getField(item, "publicationTitle"),
      "publicationTitle",
    );
    addVenueField(
      candidates,
      getField(item, "journalAbbreviation"),
      "journalAbbreviation",
      "journal",
    );
    addVenueField(candidates, getField(item, "seriesTitle"), "seriesTitle");
  }

  if (itemType !== "conferencePaper") {
    for (const field of ["proceedingsTitle", "conferenceName"]) {
      addVenueField(candidates, getField(item, field), field, "conference");
    }
  }

  for (const venue of extractExtraVenues(getField(item, "extra"))) {
    addVenueField(candidates, venue, "extra");
  }

  if (
    ["conferencePaper", "bookSection"].includes(itemType) &&
    !candidates.some(isFormalVenueCandidate)
  ) {
    const suffix = getField(item, "title").match(/\(([A-Za-z][A-Za-z0-9+/-]{1,})\)$/);
    if (suffix) addCandidate(candidates, suffix[1], "title");
  }

  addIdentifierHints(candidates, item);

  const preprintPlatform =
    candidates.map((candidate) => getPreprintPlatform(candidate.value)).find(Boolean) ||
    ["archiveID", "repository", "libraryCatalog", "DOI", "url", "extra"]
      .map((field) => getPreprintSignal(getField(item, field)))
      .find(Boolean);
  return {
    candidates,
    itemType,
    preprintPlatform,
    isPreprint: itemType === "preprint" || Boolean(
      preprintPlatform &&
      !candidates.some(isFormalVenueCandidate) &&
      !hasFormalIdentifier(item),
    ),
  };
}
