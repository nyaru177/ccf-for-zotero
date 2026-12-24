import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
  ensureCASCatalog,
  getCASCatalog,
  getCASCatalogStatusText,
  getCASCatalogVersion,
  getCASIndex,
  hasBundledCASSnapshot,
} from "../src/modules/casCatalog";
import {
  formatCASColumnDataForState,
  registerCASColumn,
  unpackCASColumnData,
} from "../src/modules/casColumn";
import { formatCASItemDiagnostics } from "../src/modules/casDiagnostics";
import { registerCCFColumn } from "../src/modules/column";
import {
  casJournalToManualResult,
  getCASMajorCategories,
  getCASMinorCategories,
  openManualCASJournalSelector,
  searchCASJournalOptions,
} from "../src/modules/casManualSelector";
import { buildCASIndex, matchCASItem } from "../src/modules/casMatcher";
import {
  filterCASItemsByDisplayStatus,
  getCASColumnDisplayState,
  getCASDisplayState,
  refreshCASItems,
} from "../src/modules/casService";
import "../src/modules/casCatalogData";
import { CASCatalog, CASItemState } from "../src/modules/casTypes";
import {
  clearCASStorageMemoryCache,
  getStoredCASState,
  ignoreCASItems,
  saveCASMatchResult,
  saveManualCASMatches,
} from "../src/modules/casStorage";
import {
  extractISSNs,
  getJournalInputFingerprint,
  normalizeISSN,
  normalizeJournalTitle,
  resolveJournalIdentityCandidates,
} from "../src/modules/journalIdentity";
import { clearStorageMemoryCache } from "../src/modules/storage";
import { testManualSelectorDialog } from "./manualSelectorDialogMock";

function makeItem(
  fields: Record<string, string>,
  itemType = "journalArticle",
  id = 1000,
): Zotero.Item {
  return {
    libraryID: 1,
    id,
    itemType,
    getField(field: string) {
      return fields[field] || "";
    },
  } as unknown as Zotero.Item;
}

const fixtureCatalog: CASCatalog = {
  version: "CAS-2025-official-pending-fixture",
  edition: "fixture",
  year: 2025,
  updateDate: "2026-08-25",
  source: "Test fixture only; not a production CAS catalog.",
  redistribution: "private-only",
  journals: [
    {
      key: "scientific-reports",
      title: "Scientific Reports",
      abbreviation: "Sci Rep",
      aliases: ["Scientific Reports"],
      issn: ["2045-2322"],
      majorPlacements: [{ category: "综合性期刊", zone: 2 }],
      minorPlacements: [
        { category: "MULTIDISCIPLINARY SCIENCES", zone: 2 },
      ],
      isTop: true,
      evidence: "fixture-row-1",
    },
    {
      key: "computer-science-review",
      title: "Computer Science Review",
      titleZh: "计算机科学评论",
      abbreviation: "Comput. Sci. Rev.",
      aliases: ["CSR"],
      issn: ["1574-0137"],
      eissn: ["1876-7745"],
      majorPlacements: [{ category: "计算机科学", zone: 1 }],
      minorPlacements: [{ category: "COMPUTER SCIENCE, THEORY & METHODS", zone: 1 }],
      isWarned: true,
      evidence: "fixture-row-2",
    },
  ],
};

describe("CAS journal matcher", () => {
  const index = buildCASIndex(fixtureCatalog);

  function mockPrefs(t: TestContext) {
    const globals = globalThis as any;
    const originalZotero = globals.Zotero;
    const prefs = new Map<string, string>();
    const set = t.mock.fn((key: string, value: string) => prefs.set(key, value));
    globals.Zotero = { Prefs: { get: (key: string) => prefs.get(key), set } };
    clearCASStorageMemoryCache();
    clearStorageMemoryCache();
    t.after(() => {
      clearCASStorageMemoryCache();
      clearStorageMemoryCache();
      globals.Zotero = originalZotero;
    });
    return set;
  }

  it("normalizes ISSN and journal titles", () => {
    assert.equal(normalizeISSN("2045-2322"), "20452322");
    assert.equal(normalizeISSN("2045 2322"), "20452322");
    assert.equal(normalizeISSN("bad"), undefined);
    assert.deepEqual(extractISSNs("ISSN 1574-0137; eISSN 1876-7745"), [
      "15740137",
      "18767745",
    ]);
    assert.equal(
      normalizeJournalTitle("The Journal of Computer Science Review"),
      "computer science review",
    );
  });

  it("matches journals by ISSN first", () => {
    const result = matchCASItem(
      makeItem({
        publicationTitle: "Something Else",
        ISSN: "2045-2322",
      }),
      index,
    );

    assert.equal(result.status, "matched");
    assert.equal(result.journalKey, "scientific-reports");
    assert.equal(result.matchMethod, "ISSN 精确匹配");
    assert.equal(result.majorPlacements?.[0]?.zone, 2);
    assert.equal(result.isTop, true);
  });

  it("matches journals by title or abbreviation when ISSN is absent", () => {
    const byTitle = matchCASItem(
      makeItem({ publicationTitle: "COMPUTER SCIENCE REVIEW" }),
      index,
    );
    const byAbbr = matchCASItem(
      makeItem({ journalAbbreviation: "Comput. Sci. Rev." }),
      index,
    );

    assert.equal(byTitle.status, "matched");
    assert.equal(byTitle.journalKey, "computer-science-review");
    assert.equal(byAbbr.status, "matched");
    assert.equal(byAbbr.journalKey, "computer-science-review");
    const normalized = matchCASItem(
      makeItem({ publicationTitle: "The Journal of Computer Science Review" }),
      index,
    );
    assert.equal(normalized.journalKey, "computer-science-review");
  });

  it("disambiguates shared ISSNs and exact titles using independent journal evidence", () => {
    const first = { ...fixtureCatalog.journals[0], title: "Shared Journal" };
    const second = { ...fixtureCatalog.journals[1], title: "Shared Journal", issn: first.issn };
    for (const journals of [[first, second], [second, first]]) {
      const ambiguousIndex = buildCASIndex({ ...fixtureCatalog, journals });
      const evidence: Record<string, string>[] = [
        { ISSN: "2045-2322" },
        { publicationTitle: "Shared Journal" },
      ];
      for (const fields of evidence) {
        const ambiguous = matchCASItem(makeItem(fields), ambiguousIndex);
        assert.equal(ambiguous.status, "not-listed");
        assert.match(ambiguous.matchMethod || "", /无法唯一确认/);
        const resolved = matchCASItem(
          makeItem({ ...fields, journalAbbreviation: "Comput. Sci. Rev." }),
          ambiguousIndex,
        );
        assert.equal(resolved.journalKey, second.key);
      }
      assert.equal(matchCASItem(
        makeItem({ publicationTitle: "Shared Journal", ISSN: "2045-2322; 1876-7745" }),
        ambiguousIndex,
      ).journalKey, second.key);
    }
  });

  it("keeps exact names distinct at normalized-title collisions in the bundled catalog", async () => {
    await ensureCASCatalog();
    const catalogIndex = getCASIndex();
    for (const [publicationTitle, key] of [
      ["AGRICULTURAL ECONOMICS", "agricultural-economics"],
      ["JOURNAL OF AGRICULTURAL ECONOMICS", "journal-of-agricultural-economics"],
      ["ACCOUNTING REVIEW", "accounting-review"],
      ["Journal of Accounting Review", "journal-of-accounting-review"],
      ["Scientific Reports", "scientific-reports"],
    ]) {
      assert.equal(matchCASItem(makeItem({ publicationTitle }), catalogIndex).journalKey, key);
    }
    for (const publicationTitle of ["The Journal of Agricultural Economics", "The Journal of Accounting Review"]) {
      const ambiguous = matchCASItem(makeItem({ publicationTitle }), catalogIndex);
      assert.equal(ambiguous.status, "not-listed");
      assert.match(ambiguous.matchMethod || "", /无法唯一确认/);
    }
  });

  it("extracts ISSNs only from dedicated fields and labeled Extra lines", async () => {
    assert.deepEqual(extractISSNs("1200280836 ABC00280836 1234\n567X"), []);
    await ensureCASCatalog();
    const catalogIndex = getCASIndex();
    const mislabeled = makeItem({ extra: "Reference ID: 00280836\nPMID: 12345678" });
    assert.deepEqual(resolveJournalIdentityCandidates(mislabeled), []);
    assert.equal(matchCASItem(mislabeled, catalogIndex).status, "unknown");
    for (const label of ["ISSN", "eISSN", "p-ISSN"]) {
      const result = matchCASItem(makeItem({
        extra: `Reference ID: 20452322\n${label} = 0028-0836`,
      }), catalogIndex);
      assert.equal(result.journalKey, "nature");
      assert.equal(result.matchedField, "extra");
    }
    // Checksum-invalid ISSNs in the snapshot must not match by ISSN, while title matching still works.
    const rejectedChecksum = matchCASItem(makeItem({ ISSN: "0030-211X" }), catalogIndex);
    assert.equal(rejectedChecksum.status, "unknown");
    const byTitleFallback = matchCASItem(
      makeItem({ publicationTitle: "RADICAL PHILOSOPHY", ISSN: "0030-211X" }),
      catalogIndex,
    );
    assert.equal(byTitleFallback.journalKey, "radical-philosophy");
    assert.equal(byTitleFallback.matchedField, "publicationTitle");
  });

  it("returns CAS None when a journal is identifiable but absent from the snapshot", () => {
    const result = matchCASItem(
      makeItem({ publicationTitle: "Journal of Extremely Local Experiments" }),
      index,
    );

    assert.equal(result.status, "not-listed");
    assert.equal(result.venueText, "Journal of Extremely Local Experiments");
    assert.match(result.matchMethod || "", /未命中当前 CAS 快照/);
  });

  it("returns Unknown when journal identity evidence is missing", () => {
    const result = matchCASItem(makeItem({}), index);
    assert.equal(result.status, "unknown");
  });

  it("returns N/A for non-journal item types", () => {
    const result = matchCASItem(
      makeItem({ proceedingsTitle: "ACL" }, "conferencePaper"),
      index,
    );
    assert.equal(result.status, "not-applicable");
  });

  it("puts applicability ahead of old CAS cache entries in display and pending selection", async (t) => {
    mockPrefs(t);
    const version = getCASCatalogVersion();
    const conference = makeItem({ proceedingsTitle: "ACL" }, "conferencePaper", 1510);
    const importedArxiv = makeItem(
      { publicationTitle: "arXiv preprint arXiv:1234.56789", extra: "Reference ID: 00280836" },
      "journalArticle",
      1511,
    );
    const bioRxiv = makeItem({ publicationTitle: "bioRxiv" }, "journalArticle", 1512);
    const preprint = makeItem({ repository: "bioRxiv" }, "preprint", 1513);
    const journal = makeItem({ publicationTitle: "Scientific Reports" }, "journalArticle", 1514);
    const applicable = makeItem({ publicationTitle: "arXiv", ISSN: "2045-2322" }, "journalArticle", 1515);
    const excluded = [conference, importedArxiv, bioRxiv, preprint];
    saveManualCASMatches(excluded, {
      status: "matched", source: "manual", journalTitle: "Old assignment",
    }, version);
    for (const item of excluded) {
      assert.equal(getCASDisplayState(item).status, "not-applicable");
      assert.equal(getCASColumnDisplayState(item).status, "not-applicable");
      assert.equal(matchCASItem(item, index).status, "not-applicable");
    }
    const filtered = await filterCASItemsByDisplayStatus(
      [...excluded, journal], ["unknown", "not-listed"],
    );
    assert.deepEqual(filtered.items, [journal]);
    assert.equal(getCASDisplayState(applicable).journalKey, "scientific-reports");
  });

  it("keeps both columns blank for nonregular items and handles minimal test items", async (t) => {
    mockPrefs(t);
    const providers: Array<(item: Zotero.Item) => string> = [];
    (globalThis as any).Zotero.ItemTreeManager = {
      async registerColumns(column: { dataProvider: (item: Zotero.Item) => string }) {
        providers.push(column.dataProvider);
      },
    };
    await registerCCFColumn();
    await registerCASColumn();
    const item = makeItem({});
    for (const provide of providers) {
      for (const methods of [
        { isRegularItem: () => false, isAttachment: () => false, isNote: () => false },
        { isRegularItem: () => true, isAttachment: () => true },
        { isNote: () => true },
      ]) {
        assert.equal(provide({ ...item, ...methods } as Zotero.Item), "");
      }
      assert.notEqual(provide(item), "");
    }
  });

  it("shows old CAS cache metadata, current column display, and the recomputed match", async (t) => {
    const writes = mockPrefs(t);
    await ensureCASCatalog();
    const item = makeItem({ publicationTitle: "Scientific Reports" });
    saveManualCASMatches([item], {
      status: "not-listed", source: "manual", venueText: "Manual title",
    }, "previous-catalog");
    const writeCount = writes.mock.callCount();
    const output = formatCASItemDiagnostics(item);
    assert.match(output, /当前缓存状态：CAS None \| Manual title（not-listed，来源 manual，目录版本 previous-catalog/);
    assert.match(output, /当前列显示：CAS None \| Manual title/);
    assert.match(output, /即时重算（来源 auto，目录版本 CAS-2025-showjcr/);
    assert.match(output, /结果：CAS \d区 \| Scientific Reports/i);
    assert.match(output, /当前列显示与即时重算结果不一致/);
    assert.equal(writes.mock.callCount(), writeCount);

    const conference = makeItem({ proceedingsTitle: "ACL" }, "conferencePaper", 1520);
    ignoreCASItems([conference]);
    const stale = formatCASItemDiagnostics(conference);
    assert.match(stale, /当前缓存状态：空白（ignored，来源 manual/);
    assert.match(stale, /当前列显示：N\/A/);
    assert.match(stale, /结果：N\/A/);
    assert.doesNotMatch(stale, /当前列显示与即时重算结果不一致/);
  });

  it("changes the journal input fingerprint when identity fields change", () => {
    const first = getJournalInputFingerprint(
      makeItem({ publicationTitle: "Scientific Reports" }),
    );
    const second = getJournalInputFingerprint(
      makeItem({ publicationTitle: "Computer Science Review" }),
    );
    assert.notEqual(first, second);
  });

  it("stores CAS state in an independent private prefs key", () => {
    let rawStore = "";
    const setCalls: Array<{ key: string; value: string }> = [];
    const originalZotero = (globalThis as any).Zotero;
    (globalThis as any).Zotero = {
      Prefs: {
        get(key: string) {
          if (key === "extensions.ccf-for-zotero.casState.manifest") return undefined;
          assert.equal(key, "extensions.ccf-for-zotero.casState");
          return rawStore;
        },
        set(key: string, value: string) {
          setCalls.push({ key, value });
          rawStore = value;
        },
      },
    };

    try {
      clearCASStorageMemoryCache();
      const item = makeItem({ ISSN: "2045-2322" }, "journalArticle", 1201);
      const result = matchCASItem(item, index);
      saveCASMatchResult(item, result, fixtureCatalog.version);
      clearCASStorageMemoryCache();

      const stored = getStoredCASState(item, fixtureCatalog.version);
      assert.equal(stored?.status, "matched");
      assert.equal(stored?.journalKey, "scientific-reports");
      assert.equal(setCalls.at(-1)?.key, "extensions.ccf-for-zotero.casState");
      assert.doesNotMatch(rawStore, /itemState/);
    } finally {
      clearCASStorageMemoryCache();
      (globalThis as any).Zotero = originalZotero;
    }
  });

  it("preserves manual CAS matches and ignored items during batch refresh", async (t) => {
    const prefs = new Map<string, string>();
    const set = t.mock.fn((key: string, value: string) => prefs.set(key, value));
    const originalZotero = (globalThis as any).Zotero;
    (globalThis as any).Zotero = {
      Prefs: { get: (key: string) => prefs.get(key), set },
    };
    clearCASStorageMemoryCache();
    try {
      const version = getCASCatalogVersion();
      const manual = makeItem({ ISSN: "2045-2322" }, "journalArticle", 1210);
      const ignored = makeItem({ ISSN: "2045-2322" }, "journalArticle", 1211);
      saveManualCASMatches([manual], {
        status: "matched",
        source: "manual",
        journalTitle: "Manual choice",
      }, version);
      ignoreCASItems([ignored]);
      const writes = set.mock.callCount();
      const protectedResult = await refreshCASItems([manual, ignored]);
      assert.equal(protectedResult.cancelled, false);
      assert.deepEqual(protectedResult.entries, []);
      assert.equal(set.mock.callCount(), writes);
      assert.equal(getStoredCASState(manual, version)?.journalTitle, "Manual choice");
      assert.equal(getStoredCASState(ignored, version)?.status, "ignored");

      await refreshCASItems([manual, ignored], { preserveManual: false });
      assert.equal(getStoredCASState(manual, version)?.journalTitle, "Scientific Reports");
      assert.equal(getStoredCASState(ignored, version)?.source, "auto");
    } finally {
      clearCASStorageMemoryCache();
      (globalThis as any).Zotero = originalZotero;
    }
  });

  it("invalidates stale automatic CAS state but preserves manual and ignored state", () => {
    const originalItem = makeItem(
      { publicationTitle: "Scientific Reports" },
      "journalArticle",
      1202,
    );
    const updatedItem = makeItem(
      { publicationTitle: "Computer Science Review" },
      "journalArticle",
      1202,
    );
    const manualItem = makeItem(
      { publicationTitle: "Something Else" },
      "journalArticle",
      1203,
    );
    const ignoredItem = makeItem(
      { publicationTitle: "Anything" },
      "journalArticle",
      1204,
    );
    let rawStore = "";
    const originalZotero = (globalThis as any).Zotero;
    (globalThis as any).Zotero = {
      Prefs: {
        get() {
          return rawStore;
        },
        set(_key: string, value: string) {
          rawStore = value;
        },
      },
    };

    try {
      clearCASStorageMemoryCache();
      saveCASMatchResult(
        originalItem,
        matchCASItem(originalItem, index),
        fixtureCatalog.version,
      );
      saveManualCASMatches(
        [manualItem],
        {
          status: "matched",
          source: "manual",
          journalKey: "scientific-reports",
          journalTitle: "Scientific Reports",
        },
        fixtureCatalog.version,
      );
      ignoreCASItems([ignoredItem]);
      clearCASStorageMemoryCache();

      assert.equal(getStoredCASState(updatedItem, fixtureCatalog.version), undefined);
      assert.equal(
        getStoredCASState(manualItem, "future-catalog")?.source,
        "manual",
      );
      assert.equal(
        getStoredCASState(ignoredItem, "future-catalog")?.status,
        "ignored",
      );
    } finally {
      clearCASStorageMemoryCache();
      (globalThis as any).Zotero = originalZotero;
    }
  });

  it("formats CAS column data with stable sort keys and concise tooltips", () => {
    const matched: CASItemState = {
      itemKey: "1:1301",
      status: "matched",
      source: "auto",
      journalKey: "computer-science-review",
      journalTitle: "Computer Science Review",
      abbreviation: "CSR",
      majorPlacements: [{ category: "计算机科学", zone: 1 }],
      minorPlacements: [{ category: "COMPUTER SCIENCE", zone: 1 }],
      matchedField: "ISSN",
      matchMethod: "ISSN 精确匹配",
      updatedAt: "2026-08-25T10:00:00.000Z",
    };
    const none: CASItemState = {
      itemKey: "1:1302",
      status: "not-listed",
      source: "auto",
      venueText: "Journal of Extremely Local Experiments",
      updatedAt: "2026-08-25T10:00:00.000Z",
    };
    const pending: CASItemState = {
      itemKey: "1:1303",
      status: "data-missing",
      source: "auto",
      matchMethod: "未内置官方/授权 CAS 全量快照",
      updatedAt: "2026-08-25T10:00:00.000Z",
    };

    const matchedData = unpackCASColumnData(formatCASColumnDataForState(matched));
    const noneData = unpackCASColumnData(formatCASColumnDataForState(none));
    const pendingData = unpackCASColumnData(
      formatCASColumnDataForState(pending),
    );

    assert.equal(matchedData.display, "CAS 1区 | CSR");
    assert.match(matchedData.sortKey, /^001\|/);
    assert.match(matchedData.title, /大类：计算机科学 1区/);
    assert.match(matchedData.title, /ISSN 精确匹配/);
    assert.equal(
      noneData.display,
      "CAS None | Journal of Extremely Local Experiments",
    );
    assert.match(noneData.sortKey, /^700\|/);
    assert.equal(pendingData.display, "CAS 数据未内置");
    assert.match(pendingData.sortKey, /^950\|/);
  });

  it("only checks the publication title on uncached CAS column reads for ordinary journals", () => {
    const fieldReads: string[] = [];
    let setCalls = 0;
    const originalZotero = (globalThis as any).Zotero;
    (globalThis as any).Zotero = {
      Prefs: {
        get() {
          return "";
        },
        set() {
          setCalls += 1;
        },
      },
    };

    try {
      clearCASStorageMemoryCache();
      const item = {
        libraryID: 1,
        id: 1303,
        itemType: "journalArticle",
        getField(field: string) {
          fieldReads.push(field);
          return "Information Processing & Management";
        },
      } as unknown as Zotero.Item;

      const state = getCASColumnDisplayState(item);
      assert.equal(state.status, "unknown");
      assert.deepEqual(fieldReads, ["publicationTitle"]);
      assert.equal(setCalls, 0);
    } finally {
      clearCASStorageMemoryCache();
      (globalThis as any).Zotero = originalZotero;
    }
  });

  it("searches CAS manual options by ISSN, title, abbreviation, category, and filters", () => {
    assert.equal(
      searchCASJournalOptions("2045-2322", {}, 5, fixtureCatalog)[0]?.journal.key,
      "scientific-reports",
    );
    assert.equal(
      searchCASJournalOptions("计算机科学评论", {}, 5, fixtureCatalog)[0]?.journal.key,
      "computer-science-review",
    );
    assert.equal(
      searchCASJournalOptions("CSR", {}, 5, fixtureCatalog)[0]?.journal.key,
      "computer-science-review",
    );
    assert.equal(
      searchCASJournalOptions("Scientific Reports", {}, 5, fixtureCatalog)[0]?.journal.key,
      "scientific-reports",
    );
    assert.equal(
      searchCASJournalOptions(
        "theory methods",
        { zone: 1, minorCategory: "COMPUTER SCIENCE, THEORY & METHODS" },
        5,
        fixtureCatalog,
      )[0]?.journal.key,
      "computer-science-review",
    );
    assert.equal(
      searchCASJournalOptions("", { flag: "top" }, 5, fixtureCatalog)[0]?.journal.key,
      "scientific-reports",
    );
    assert.equal(
      searchCASJournalOptions("", { flag: "warned" }, 5, fixtureCatalog)[0]?.journal.key,
      "computer-science-review",
    );
    assert.deepEqual(new Set(getCASMajorCategories(fixtureCatalog)), new Set([
      "综合性期刊",
      "计算机科学",
    ]));
    assert.deepEqual(getCASMinorCategories(fixtureCatalog), [
      "COMPUTER SCIENCE, THEORY & METHODS",
      "MULTIDISCIPLINARY SCIENCES",
    ]);
  });

  testManualSelectorDialog({
    prefix: "cas",
    open: openManualCASJournalSelector,
    missingQuery: "IACR Communications in Cryptology",
    broadQuery: "machine",
    exactQuery: "2045-2322",
    exactTitle: "Scientific Reports",
    title: (journal) => journal.title,
    filterCount: 4,
  });

  it("requires search evidence across the complete 21,772-journal CAS snapshot", async () => {
    const catalog = await ensureCASCatalog();
    assert.equal(catalog.journals.length, 21_772);
    const academicMedicine = catalog.journals.find((journal) => journal.key === "academic-medicine");
    assert.equal(academicMedicine?.isTop, true);
    assert.equal(academicMedicine?.majorPlacements[0]?.zone, 1);
    for (const query of [
      "Transactions on Machine Learning Research",
      "TMLR",
      "IACR Communications in Cryptology",
      "definitely-nonexistent-venue",
      "no-such-journal-xyz",
    ]) {
      assert.deepEqual(searchCASJournalOptions(query), [], query);
      assert.deepEqual(searchCASJournalOptions(query, { zone: 1, flag: "top" }), [], query);
    }
    for (const query of ["2045-2322", "Scientific Reports"]) {
      const [first] = searchCASJournalOptions(query);
      assert.equal(first?.journal.key, "scientific-reports");
      assert.equal(first?.exactMatch, true);
    }
    assert.equal(searchCASJournalOptions("Academic Medicine")[0]?.journal, academicMedicine);
  });


  it("converts a CAS journal into a manual match result", () => {
    const result = casJournalToManualResult(fixtureCatalog.journals[1]);
    assert.equal(result.status, "matched");
    assert.equal(result.source, "manual");
    assert.equal(result.journalKey, "computer-science-review");
    assert.equal(result.abbreviation, "Comput. Sci. Rev.");
    assert.deepEqual(result.issn, ["15740137", "18767745"]);
    assert.equal(result.majorPlacements?.[0]?.zone, 1);
    assert.equal(result.matchMethod, "用户手动选择 CAS 期刊");
  });

  it("reports the bundled CAS snapshot when production data is present", async () => {
    const originalZotero = (globalThis as any).Zotero;
    (globalThis as any).Zotero = {
      Prefs: {
        get() {
          return "";
        },
      },
    };

    try {
      clearCASStorageMemoryCache();
      await ensureCASCatalog();
      const catalog = getCASCatalog();
      assert.equal(hasBundledCASSnapshot(), true);
      assert.equal(catalog.dataStatus, "third-party-snapshot");
      assert.ok(catalog.journals.length > 20000);
      assert.match(getCASCatalogStatusText(), /第三方公开快照/);
      const state = getCASDisplayState(
        makeItem({ ISSN: "0360-0300" }, "journalArticle", 1304),
      );
      assert.equal(state.status, "matched");
      assert.equal(state.journalKey, "acm-computing-surveys");

      const ipm = getCASDisplayState(
        makeItem(
          { publicationTitle: "Information Processing & Management" },
          "journalArticle",
          1305,
        ),
      );
      const ipmData = unpackCASColumnData(formatCASColumnDataForState(ipm));
      assert.equal(ipm.status, "matched");
      assert.equal(ipm.journalKey, "information-processing-and-management");
      assert.equal(ipm.majorPlacements?.[0]?.zone, 1);
      assert.equal(ipmData.display, "CAS 1区 | INFORMATION PROCESSING & MANAGEMENT");
    } finally {
      clearCASStorageMemoryCache();
      (globalThis as any).Zotero = originalZotero;
    }
  });
});
