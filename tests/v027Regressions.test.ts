import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import hooks from "../src/hooks";
import "../src/modules/casCatalogData";
import { CAS_CURATED_ABBREVIATIONS } from "../src/modules/casAbbreviations";
import { ensureCASCatalog, getCASCatalog, getCASCatalogVersion } from "../src/modules/casCatalog";
import {
  formatCASBadgeTiers,
  formatCASColumnDataForState,
  unpackCASColumnData,
} from "../src/modules/casColumn";
import { formatCASItemDiagnostics } from "../src/modules/casDiagnostics";
import { searchCASJournalOptions } from "../src/modules/casManualSelector";
import { buildCASIndex, matchCASItem } from "../src/modules/casMatcher";
import { getCASColumnDisplayState, refreshCASItems } from "../src/modules/casService";
import {
  clearCASItemStates,
  clearCASStorageMemoryCache,
  getStoredCASState,
  ignoreCASItems,
  invalidateCASItemStates,
} from "../src/modules/casStorage";
import {
  formatCCFBadgeTiers,
  formatColumnDataForState,
  unpackColumnData,
} from "../src/modules/column";
import { formatItemDiagnostics } from "../src/modules/diagnostics";
import { venueToManualResult } from "../src/modules/manualSelector";
import { getVenues } from "../src/modules/matcher";
import { isValidISSNChecksum, normalizeISSN } from "../src/modules/journalIdentity";
import {
  getColumnDisplayState,
  refreshItemsRank,
  resolveItemRank,
} from "../src/modules/rankService";
import {
  clearItemStates,
  clearStorageMemoryCache,
  getStoredState,
  ignoreItem,
  invalidateItemStates,
} from "../src/modules/storage";
import { ItemRankState, NonMainDisplaySettings } from "../src/modules/types";

let nextID = 10000;

function makeItem(
  fields: Record<string, string | undefined>,
  itemType = "journalArticle",
  id = ++nextID,
): Zotero.Item {
  return {
    libraryID: 1,
    id,
    itemType,
    isRegularItem: () => true,
    getField: (field: string) => fields[field] || "",
  } as unknown as Zotero.Item;
}

const enhancedSettings: NonMainDisplaySettings = {
  nonMainDisplayMode: "enhanced",
  customTrackPolicies: {
    findings: "downgrade-1",
    workshop: "downgrade-1",
    short: "downgrade-1",
    demo: "tag-only",
  },
  distinguishNonMainInList: true,
  showParentVenueInTooltip: true,
  includeNonMainInSort: true,
};

const strictSettings: NonMainDisplaySettings = {
  ...enhancedSettings,
  nonMainDisplayMode: "strict",
};

const customSettings: NonMainDisplaySettings = {
  ...enhancedSettings,
  nonMainDisplayMode: "custom",
};

function setupMockZotero(t: TestContext, options: { failWrite?: () => boolean } = {}) {
  const globals = globalThis as any;
  const saved = { Zotero: globals.Zotero, ztoolkit: globals.ztoolkit };
  const prefs = new Map<string, string | boolean>();
  const repaint = t.mock.fn();
  globals.ztoolkit = { log: t.mock.fn() };
  globals.Zotero = {
    closing: false,
    Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, value: string | boolean) => {
        if (options.failWrite?.()) throw new Error("mock write failed");
        prefs.set(key, value);
      },
      clear: (key: string) => prefs.delete(key),
    },
    getMainWindows: () => [],
    getActiveZoteroPane: () => ({
      itemsView: {
        getRowIndexByID: () => 0,
        invalidateRowCache: repaint,
        tree: { invalidateRow: repaint, invalidate: repaint },
      },
    }),
  };
  clearStorageMemoryCache();
  clearCASStorageMemoryCache();
  t.after(() => {
    clearStorageMemoryCache();
    clearCASStorageMemoryCache();
    Object.assign(globals, saved);
  });
  return { prefs, repaint };
}

function toRankState(result: ReturnType<typeof resolveItemRank>, itemKey = "1:1"): ItemRankState {
  return {
    ...result,
    itemKey,
    updatedAt: "2026-12-25T00:00:00.000Z",
  };
}

describe("v0.2.7 regressions and non-main enhancements", () => {
  it("blocks cross-field parent conference promotion while keeping independent CCF workshops", () => {
    const cvprWorkshopWithParent = resolveItemRank(
      makeItem({ proceedingsTitle: "CVPR Workshops", conferenceName: "CVPR" }, "conferencePaper"),
    );
    assert.equal(cvprWorkshopWithParent.status, "none");
    assert.equal(cvprWorkshopWithParent.rank, undefined);
    assert.equal(cvprWorkshopWithParent.officialRank, undefined);
    assert.equal(cvprWorkshopWithParent.trackType, "workshop");
    assert.equal(cvprWorkshopWithParent.parentRank, "A");
    assert.equal(cvprWorkshopWithParent.parentAbbr, "CVPR");

    const findingsWithParent = resolveItemRank(
      makeItem(
        {
          proceedingsTitle: "Findings of the Association for Computational Linguistics: ACL 2024",
          conferenceName: "ACL",
        },
        "conferencePaper",
      ),
    );
    assert.equal(findingsWithParent.status, "none");
    assert.equal(findingsWithParent.rank, undefined);
    assert.equal(findingsWithParent.officialRank, undefined);
    assert.equal(findingsWithParent.trackType, "findings");
    assert.equal(findingsWithParent.parentRank, "A");
    assert.equal(findingsWithParent.parentAbbr, "ACL");

    const cvprWithWorkshopDOI = resolveItemRank(
      makeItem(
        {
          proceedingsTitle: "CVPR",
          DOI: "10.1109/CVPRW63382.2024.00123",
        },
        "conferencePaper",
      ),
    );
    assert.equal(cvprWithWorkshopDOI.status, "none");
    assert.equal(cvprWithWorkshopDOI.trackType, "workshop");
    assert.equal(cvprWithWorkshopDOI.parentRank, "A");
    assert.equal(cvprWithWorkshopDOI.parentAbbr, "CVPR");

    // Independent CCF-listed workshop stays officially ranked.
    const hotSec = resolveItemRank(
      makeItem({ proceedingsTitle: "USENIX Workshop on Hot Topics in Security" }, "conferencePaper"),
    );
    assert.equal(hotSec.status, "matched");
    assert.equal(hotSec.rank, "C");
    assert.equal(hotSec.officialRank, "C");
    assert.equal(hotSec.abbr, "HotSec");

    // Unaffiliated workshops must never falsely inherit a parent conference rank.
    for (const proceedingsTitle of [
      "FEVER - Fact Extraction VERification Workshop, Proc. Workshop",
      "Proceedings of the 5th ACM International Workshop on Multimedia AI against Disinformation",
    ]) {
      const result = resolveItemRank(makeItem({ proceedingsTitle }, "conferencePaper"));
      assert.equal(result.status, "none");
      assert.equal(result.trackType, "workshop");
      assert.equal(result.parentRank, undefined);
      assert.equal(result.parentAbbr, undefined);
      assert.equal(
        unpackColumnData(formatColumnDataForState(toRankState(result), enhancedSettings)).display,
        "Workshop",
      );
    }
  });

  it("renders strict, enhanced, and custom non-main modes with expected sorting order", () => {
    const aclFindings = toRankState(
      resolveItemRank(
        makeItem(
          { proceedingsTitle: "Findings of the Association for Computational Linguistics: ACL 2024" },
          "conferencePaper",
        ),
      ),
    );
    const cvprWorkshop = toRankState(
      resolveItemRank(makeItem({ proceedingsTitle: "CVPR Workshops" }, "conferencePaper")),
    );
    const emnlpFindings = toRankState(
      resolveItemRank(
        makeItem(
          { proceedingsTitle: "Findings of the Association for Computational Linguistics: EMNLP 2024" },
          "conferencePaper",
        ),
      ),
    );
    const aclMain = toRankState(resolveItemRank(makeItem({ proceedingsTitle: "ACL" }, "conferencePaper")));
    const eccvMain = toRankState(resolveItemRank(makeItem({ proceedingsTitle: "ECCV" }, "conferencePaper")));
    const colingMain = toRankState(resolveItemRank(makeItem({ proceedingsTitle: "COLING" }, "conferencePaper")));
    const cMain = toRankState(resolveItemRank(makeItem({ proceedingsTitle: "IJCNN" }, "conferencePaper")));
    const plainNone = toRankState(resolveItemRank(makeItem({ publicationTitle: "Nature" })));
    const preprint = toRankState(resolveItemRank(makeItem({ repository: "arXiv" }, "preprint")));
    const unknown = toRankState(resolveItemRank(makeItem({})));

    // Enhanced mode
    const af = unpackColumnData(formatColumnDataForState(aclFindings, enhancedSettings));
    const aw = unpackColumnData(formatColumnDataForState(cvprWorkshop, enhancedSettings));
    assert.equal(af.display, "A-F | ACL");
    assert.equal(aw.display, "A-W | CVPR");
    assert.match(af.title, /关联主会：ACL/);
    assert.match(af.title, /主会等级：CCF A/);
    assert.match(af.title, /不计入 CCF 正式目录/);

    // Verify sorting order: A > A-F > B > A-W > B-F > C > None > Preprint > Unknown
    const sortKey = (s: ItemRankState) =>
      unpackColumnData(formatColumnDataForState(s, enhancedSettings)).sortKey;
    assert.ok(sortKey(aclMain) < sortKey(aclFindings));
    assert.ok(sortKey(aclFindings) < sortKey(eccvMain));
    assert.ok(sortKey(eccvMain) < sortKey(cvprWorkshop));
    assert.ok(sortKey(cvprWorkshop) < sortKey(emnlpFindings));
    assert.ok(sortKey(emnlpFindings) < sortKey(cMain));
    assert.ok(sortKey(cMain) < sortKey(plainNone));
    assert.ok(sortKey(plainNone) < sortKey(preprint));
    assert.ok(sortKey(preprint) < sortKey(unknown));
    assert.ok(sortKey(colingMain) < sortKey(cMain));

    // Strict mode
    const afStrict = unpackColumnData(formatColumnDataForState(aclFindings, strictSettings));
    assert.equal(afStrict.display, "None · Findings | ACL");
    assert.ok(afStrict.sortKey.startsWith("700|"));

    // Custom downgrade mode
    const afCustom = unpackColumnData(formatColumnDataForState(aclFindings, customSettings));
    const awCustom = unpackColumnData(formatColumnDataForState(cvprWorkshop, customSettings));
    assert.equal(afCustom.display, "B* | ACL Findings");
    assert.equal(awCustom.display, "B* | CVPR Workshop");
    assert.match(afCustom.title, /自定义参考等级/);

    // When includeNonMainInSort is false, non-main sorts in the None tier.
    const noSortSettings: NonMainDisplaySettings = {
      ...enhancedSettings,
      includeNonMainInSort: false,
    };
    assert.ok(
      unpackColumnData(formatColumnDataForState(aclFindings, noSortSettings)).sortKey.startsWith("700|"),
    );
  });

  it("formats compact badge tiers for narrow CCF and CAS columns", () => {
    assert.deepEqual(formatCCFBadgeTiers("CCF A | TPAMI"), {
      wide: "CCF A | TPAMI",
      medium: "A · TPAMI",
      narrow: "A",
    });
    assert.deepEqual(formatCCFBadgeTiers("A-F | ACL"), {
      wide: "A-F | ACL",
      medium: "A-F · ACL",
      narrow: "A-F",
    });
    assert.deepEqual(formatCCFBadgeTiers("B* | ACL Findings"), {
      wide: "B* | ACL Findings",
      medium: "B* · ACL",
      narrow: "B*",
    });
    assert.deepEqual(formatCASBadgeTiers("CAS 1区 | NATURE", true), {
      wide: "CAS 1区 | NATURE",
      medium: "1区 · Top",
      narrow: "1区",
    });
    assert.deepEqual(formatCASBadgeTiers("CAS 待确认 | JCST"), {
      wide: "CAS 待确认 | JCST",
      medium: "待确认",
      narrow: "待定",
    });
  });

  it("displays rank and full name for all 47 no-abbreviation CCF catalog entries", (t) => {
    setupMockZotero(t);
    const noAbbr = getVenues().filter((v) => !v.abbr);
    assert.equal(noAbbr.length, 47);
    for (const venue of noAbbr) {
      const item =
        venue.kind === "conference"
          ? makeItem({ proceedingsTitle: venue.fullName }, "conferencePaper")
          : makeItem({ publicationTitle: venue.fullName }, "journalArticle");
      const auto = resolveItemRank(item);
      const autoDisplay = unpackColumnData(
        formatColumnDataForState(toRankState(auto), enhancedSettings),
      ).display;
      const manualDisplay = unpackColumnData(
        formatColumnDataForState(toRankState(venueToManualResult(venue)), enhancedSettings),
      ).display;
      assert.equal(autoDisplay, `CCF ${venue.rank} | ${venue.fullName}`);
      assert.equal(manualDisplay, `CCF ${venue.rank} | ${venue.fullName}`);
      assert.doesNotMatch(formatItemDiagnostics(item), /结果：CCF [A-Z0-9]+ \| \n/);
    }
  });

  it("suppresses title trailing acronyms when formal venue is present", () => {
    const natureAcl = resolveItemRank(
      makeItem({ publicationTitle: "Nature", title: "Anterior cruciate ligament (ACL)" }),
    );
    assert.equal(natureAcl.status, "none");
    assert.equal(natureAcl.abbr, undefined);

    const natureIr = resolveItemRank(
      makeItem({ publicationTitle: "Nature", title: "Evaluating information retrieval (IR)" }),
    );
    assert.equal(natureIr.status, "none");
    assert.equal(natureIr.abbr, undefined);

    // Bare conference paper without formal venue still resolves via title suffix.
    const bareConf = resolveItemRank(
      makeItem({ title: "A paper (ICML)" }, "conferencePaper"),
    );
    assert.equal(bareConf.status, "matched");
    assert.equal(bareConf.abbr, "ICML");
  });

  it("matches exact full names first and disambiguates FSE and dual-catalog overlaps", () => {
    assert.equal(resolveItemRank(makeItem({ publicationTitle: "Proceedings of the IEEE" })).abbr, "Proc. IEEE");
    assert.equal(
      resolveItemRank(makeItem({ publicationTitle: "Proceedings of the ACM on Human-Computer Interaction" })).abbr,
      "PACMHCI",
    );
    assert.equal(
      resolveItemRank(
        makeItem({ publicationTitle: "IEEE Transactions on Very Large Scale Integration (VLSI) Systems" }),
      ).abbr,
      "TVLSI",
    );

    const fseDisambiguated = resolveItemRank(
      makeItem(
        {
          proceedingsTitle: "FSE 2024",
          conferenceName: "ACM International Conference on the Foundations of Software Engineering",
        },
        "conferencePaper",
      ),
    );
    assert.equal(fseDisambiguated.status, "matched");
    assert.equal(fseDisambiguated.rank, "A");

    const fseBare = resolveItemRank(makeItem({ proceedingsTitle: "FSE" }, "conferencePaper"));
    assert.equal(fseBare.status, "none");
    assert.match(fseBare.matchMethod || "", /多个 CCF 候选/);

    const jcst = resolveItemRank(
      makeItem({ publicationTitle: "Journal of Computer Science and Technology" }),
    );
    assert.equal(jcst.status, "matched");
    assert.match(jcst.secondaryCatalog || "", /2025 高质量期刊 T1/);
  });

  it("keeps invalidated CCF and CAS auto caches stale across simulated restarts and repaints on modify", async (t) => {
    const { repaint } = setupMockZotero(t);
    await ensureCASCatalog();

    const confFields: Record<string, string> = { proceedingsTitle: "CVPR" };
    const confItem = makeItem(confFields, "conferencePaper", 5001);
    await refreshItemsRank([confItem]);
    assert.equal(getColumnDisplayState(confItem).rank, "A");

    confFields.proceedingsTitle = "CVPR Workshops";
    invalidateItemStates([confItem.id]);
    assert.notEqual(getColumnDisplayState(confItem).rank, "A");
    clearStorageMemoryCache();
    assert.notEqual(getColumnDisplayState(confItem).rank, "A");

    const journalFields: Record<string, string> = { publicationTitle: "Nature" };
    const journalItem = makeItem(journalFields, "journalArticle", 5002);
    await refreshCASItems([journalItem]);
    assert.equal(getCASColumnDisplayState(journalItem).status, "matched");

    journalFields.publicationTitle = "Journal of Extremely Local Experiments";
    invalidateCASItemStates([journalItem.id]);
    assert.equal(getCASColumnDisplayState(journalItem).status, "unknown");
    clearCASStorageMemoryCache();
    assert.equal(getCASColumnDisplayState(journalItem).status, "unknown");

    // hooks.onNotify("modify") repaints immediately when auto-classify is disabled.
    (globalThis as any).Zotero.Prefs.set("extensions.ccf-for-zotero.autoClassifyNewItems", false);
    const before = repaint.mock.callCount();
    await hooks.onNotify("modify", "item", [journalItem.id], {});
    assert.ok(repaint.mock.callCount() > before);
  });

  it("validates ISSN checksums, flags conflicts, supports curated abbreviations, and separates major/any zones", async () => {
    const catalog = await ensureCASCatalog();
    const index = buildCASIndex(catalog);

    assert.equal(isValidISSNChecksum("0162-8828"), true);
    assert.equal(isValidISSNChecksum("2576-989X"), false);
    assert.equal(normalizeISSN("2576-989X"), undefined);
    assert.equal(normalizeISSN("1234-5678"), undefined);

    for (const entry of [
      { publicationTitle: "Nature", ISSN: "2576-989X" },
      { publicationTitle: "Nature", extra: "ISSN: 2576-989X" },
    ]) {
      const result = matchCASItem(makeItem(entry), index);
      assert.equal(result.journalTitle?.toLowerCase(), "nature");
    }

    // Valid ISSN conflicting with journal title flags conflict while preserving ISSN priority.
    const conflict = matchCASItem(
      makeItem({ publicationTitle: "Nature", ISSN: "0036-8075" }),
      index,
    );
    assert.equal(conflict.journalTitle?.toLowerCase(), "science");
    assert.equal(conflict.conflictReason, "issn-title-conflict");
    assert.match(formatCASColumnDataForState({ ...conflict, itemKey: "1:9", updatedAt: "" }), /冲突提示/);

    // Ambiguous JCST without ISSN shows 待确认 badge with candidate names.
    const jcst = matchCASItem(
      makeItem({ publicationTitle: "Journal of Computer Science and Technology" }),
      index,
    );
    assert.equal(jcst.status, "not-listed");
    assert.equal(jcst.conflictReason, "ambiguous");
    const jcstCol = unpackCASColumnData(
      formatCASColumnDataForState({ ...jcst, itemKey: "1:10", updatedAt: "" }),
    );
    assert.match(jcstCol.display, /^CAS 待确认 \|/);
    assert.match(formatCASItemDiagnostics(makeItem({ publicationTitle: "Journal of Computer Science and Technology" })), /CAS 待确认/);

    // Every curated ISSN in casAbbreviations.ts must exist in the snapshot and pass mod-11 checksum.
    const validCatalogISSNs = new Set<string>();
    for (const journal of catalog.journals) {
      for (const raw of [...(journal.issn || []), ...(journal.eissn || [])]) {
        const n = normalizeISSN(raw);
        if (n) validCatalogISSNs.add(n);
      }
    }
    for (const entry of CAS_CURATED_ABBREVIATIONS) {
      for (const issn of entry.issns) {
        assert.equal(isValidISSNChecksum(issn), true, `invalid checksum in casAbbreviations: ${issn}`);
        assert.equal(validCatalogISSNs.has(normalizeISSN(issn)!), true, `ISSN missing from catalog: ${issn}`);
      }
    }

    for (const abbr of ["TPAMI", "TKDE", "JMLR", "TIFS", "Nat Commun"]) {
      const options = searchCASJournalOptions(abbr, {}, 10, catalog);
      assert.ok(options.length >= 1, `expected CAS search hit for ${abbr}`);
    }
    assert.ok(searchCASJournalOptions("JCST", {}, 10, catalog).length >= 2);

    // Major-zone 1 filter returns strictly major zone 1 journals (differentMajor === 0).
    const major1 = searchCASJournalOptions("", { zone: 1, zoneScope: "major" }, 50000, catalog);
    const differentMajor = major1.filter((h) => h.journal.majorPlacements[0]?.zone !== 1);
    assert.equal(differentMajor.length, 0);
    const any1 = searchCASJournalOptions("", { zone: 1, zoneScope: "any" }, 50000, catalog);
    assert.ok(any1.length > major1.length);
  });

  it("keeps CCF and CAS memory caches consistent when preference writes fail", async (t) => {
    let fail = false;
    setupMockZotero(t, { failWrite: () => fail });
    await ensureCASCatalog();

    const item = makeItem({ publicationTitle: "Nature" }, "journalArticle", 6001);
    await refreshItemsRank([item]);
    await refreshCASItems([item]);
    const ccfOld = getStoredState(item)?.status;
    const casOld = getStoredCASState(item, getCASCatalogVersion())?.status;

    fail = true;
    assert.throws(() => ignoreItem(item));
    assert.throws(() => clearItemStates([item]));
    assert.throws(() => ignoreCASItems([item]));
    assert.throws(() => clearCASItemStates([item]));
    fail = false;

    assert.equal(getStoredState(item)?.status, ccfOld);
    assert.equal(getStoredCASState(item, getCASCatalogVersion())?.status, casOld);
  });

  it("keeps unmatched CCF classification fast with bounded lookup memoization", () => {
    const start = performance.now();
    for (let i = 0; i < 500; i++) {
      const pub =
        i < 200
          ? `Unknown Specialty Journal Series ${i}`
          : ["Nature", "Science", "IEEE Access", "Scientific Reports", "PLOS ONE"][i % 5];
      const result = resolveItemRank(makeItem({ publicationTitle: pub }));
      assert.equal(result.status, "none");
    }
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 1000, `expected 500 unmatched lookups < 1000ms, got ${elapsed.toFixed(1)}ms`);
  });

  it("handles v0.2.8 acceptance fixes: underscore/hyphen workshops, journal title suppression, parent conflicts, short findings, weak CAS guard, and narrow labels", async () => {
    // P1-1: underscore / legacy CVF / hyphenated workshops must NOT match official A.
    for (const item of [
      makeItem({ proceedingsTitle: "CVPR", url: "https://openaccess.thecvf.com/content_CVPRW_2020/html/w1/Smith_Example_CVPRW_2020_paper.html" }, "conferencePaper"),
      makeItem({ proceedingsTitle: "CVPR", url: "https://openaccess.thecvf.com/Smith_Example_CVPRW_2024_paper.pdf" }, "conferencePaper"),
      makeItem({ proceedingsTitle: "ICCV", url: "https://openaccess.thecvf.com/content_ICCVW_2019/html/Smith_Example_ICCVW_2019_paper.html" }, "conferencePaper"),
      makeItem({ proceedingsTitle: "CVPR-W", conferenceName: "CVPR" }, "conferencePaper"),
      makeItem({ proceedingsTitle: "CVPR-W 2024", conferenceName: "CVPR" }, "conferencePaper"),
    ]) {
      const r = resolveItemRank(item);
      assert.equal(r.status, "none");
      assert.equal(r.trackType, "workshop");
      assert.equal(r.officialRank, undefined);
    }

    // P1-2: journalArticle without venue fields must NEVER infer ACL from title.
    for (const fields of [
      { title: "Anterior cruciate ligament (ACL)", ISSN: "0028-0836" },
      { title: "Anterior cruciate ligament (ACL)", extra: "ISSN: 0028-0836" },
      { title: "Anterior cruciate ligament (ACL)" },
    ]) {
      const r = resolveItemRank(makeItem(fields, "journalArticle"));
      assert.notEqual(r.abbr, "ACL");
      assert.equal(r.status, "unknown");
    }

    // P1-3: conflicting non-main parent clues fall back to track-only + parent-conflict flag.
    for (const item of [
      makeItem({ proceedingsTitle: "CVPR Workshops", conferenceName: "ACL" }, "conferencePaper"),
      makeItem({ proceedingsTitle: "Findings of ACL", conferenceName: "EMNLP" }, "conferencePaper"),
      makeItem({ proceedingsTitle: "CVPR", DOI: "10.1109/ICCVW.2025.12345" }, "conferencePaper"),
      makeItem({ proceedingsTitle: "ACL", DOI: "10.18653/v1/2024.findings-emnlp.10" }, "conferencePaper"),
    ]) {
      const r = resolveItemRank(item);
      assert.equal(r.status, "none");
      assert.equal(r.parentAbbr, undefined);
      assert.equal(r.parentRank, undefined);
      assert.equal(r.conflictReason, "parent-conflict");
      const col = unpackColumnData(formatColumnDataForState(toRankState(r), enhancedSettings));
      assert.match(col.title, /冲突提示：/);
    }

    // P3-2: short anchored "Findings ACL 2024" resolves parent ACL.
    const shortFindings = resolveItemRank(makeItem({ proceedingsTitle: "Findings ACL 2024" }, "conferencePaper"));
    assert.equal(shortFindings.trackType, "findings");
    assert.equal(shortFindings.parentAbbr, "ACL");
    assert.equal(shortFindings.parentRank, "A");

    // P2-3: weak CAS normalization must not collapse "Journal of Nature" / "Journal of Science".
    const catalog = await ensureCASCatalog();
    const index = buildCASIndex(catalog);
    for (const title of ["Journal of Nature", "Journal of Science"]) {
      const r = matchCASItem(makeItem({ publicationTitle: title }), index);
      assert.equal(r.status, "not-listed");
    }

    // P2-2: ultra-narrow tier labels fit tightly in 55-68 px columns.
    assert.equal(formatCCFBadgeTiers("CCF None | Nature").narrow, "无");
    assert.equal(formatCCFBadgeTiers("None · Findings | ACL").narrow, "无");
    assert.equal(formatCASBadgeTiers("CAS None | Nature").narrow, "无");
    assert.equal(formatCASBadgeTiers("CAS 待确认 | JCST").narrow, "待定");
  });
});
