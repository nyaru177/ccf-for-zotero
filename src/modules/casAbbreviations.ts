import { normalizeExactJournalTitle, normalizeISSN } from "./journalIdentity";

/**
 * Curated, verified abbreviations and ISO abbreviations for common CS/AI/SE/
 * Security/Systems/Networks/HCI and multidisciplinary journals, keyed by valid
 * CAS catalog ISSNs. Bare 2-letter ambiguous codes (TC, PR, CL, NN) and
 * journals absent from the CAS snapshot (e.g., TMLR) are intentionally omitted.
 */
export const CAS_CURATED_ABBREVIATIONS: ReadonlyArray<{
  issns: readonly string[];
  aliases: readonly string[];
}> = [
  { issns: ["0162-8828", "1939-3539"], aliases: ["TPAMI", "IEEE Trans. Pattern Anal. Mach. Intell."] },
  { issns: ["1041-4347", "1558-2191"], aliases: ["TKDE", "IEEE Trans. Knowl. Data Eng."] },
  { issns: ["1532-4435"], aliases: ["JMLR", "J. Mach. Learn. Res."] },
  { issns: ["1556-6013", "1556-6021"], aliases: ["TIFS", "IEEE Trans. Inf. Forensics Secur."] },
  { issns: ["0098-5589", "1939-3520"], aliases: ["TSE", "IEEE Trans. Softw. Eng."] },
  { issns: ["1049-331X", "1557-7392"], aliases: ["TOSEM", "ACM Trans. Softw. Eng. Methodol."] },
  { issns: ["1046-8188", "1558-2868"], aliases: ["TOIS", "ACM Trans. Inf. Syst."] },
  { issns: ["0362-5915", "1557-4644"], aliases: ["TODS", "ACM Trans. Database Syst."] },
  { issns: ["0730-0301", "1557-7368"], aliases: ["TOG", "ACM Trans. Graph."] },
  { issns: ["1073-0516", "1557-7325"], aliases: ["TOCHI", "ACM Trans. Comput.-Hum. Interact."] },
  { issns: ["0164-0925", "1558-4593"], aliases: ["TOPLAS", "ACM Trans. Program. Lang. Syst."] },
  { issns: ["0734-2071", "1557-7333"], aliases: ["TOCS", "ACM Trans. Comput. Syst."] },
  { issns: ["1551-6857", "1551-6865"], aliases: ["TOMM", "ACM Trans. Multimedia Comput. Commun. Appl."] },
  { issns: ["1556-4681", "1556-472X"], aliases: ["TKDD", "ACM Trans. Knowl. Discov. Data"] },
  { issns: ["2157-6904", "2157-6912"], aliases: ["TIST", "ACM Trans. Intell. Syst. Technol."] },
  { issns: ["1559-1131", "1559-114X"], aliases: ["TWEB", "ACM Trans. Web"] },
  { issns: ["0360-0300", "1557-7341"], aliases: ["CSUR", "ACM Comput. Surv."] },
  { issns: ["0004-5411", "1557-735X"], aliases: ["JACM", "J. ACM"] },
  { issns: ["0001-0782", "1557-7317"], aliases: ["CACM", "Commun. ACM"] },
  { issns: ["1057-7149", "1941-0042"], aliases: ["TIP", "IEEE Trans. Image Process."] },
  { issns: ["1077-2626", "1941-0506"], aliases: ["TVCG", "IEEE Trans. Vis. Comput. Graph."] },
  { issns: ["1520-9210", "1941-0077"], aliases: ["TMM", "IEEE Trans. Multimedia"] },
  { issns: ["2162-237X", "2162-2388"], aliases: ["TNNLS", "IEEE Trans. Neural Netw. Learn. Syst."] },
  { issns: ["2168-2267", "2168-2275"], aliases: ["TCYB", "IEEE Trans. Cybern."] },
  { issns: ["1063-6706", "1941-0034"], aliases: ["TFS", "IEEE Trans. Fuzzy Syst."] },
  { issns: ["1089-778X", "1941-0026"], aliases: ["TEVC", "IEEE Trans. Evol. Comput."] },
  { issns: ["2329-9290", "2329-9304"], aliases: ["TASLP", "IEEE/ACM Trans. Audio Speech Lang. Process."] },
  { issns: ["1045-9219", "1558-2183"], aliases: ["TPDS", "IEEE Trans. Parallel Distrib. Syst."] },
  { issns: ["1536-1233", "1558-0660"], aliases: ["TMC", "IEEE Trans. Mob. Comput."] },
  { issns: ["1063-6692", "1558-2566"], aliases: ["TON", "IEEE/ACM Trans. Netw."] },
  { issns: ["0733-8716", "1558-0008"], aliases: ["JSAC", "IEEE J. Sel. Areas Commun."] },
  { issns: ["1536-1276", "1558-2248"], aliases: ["TWC", "IEEE Trans. Wireless Commun."] },
  { issns: ["1545-5971", "1941-0018"], aliases: ["TDSC", "IEEE Trans. Dependable Secur. Comput."] },
  { issns: ["1551-3203", "1941-0050"], aliases: ["TII", "IEEE Trans. Ind. Inform."] },
  { issns: ["0278-0046", "1557-9948"], aliases: ["TIE", "IEEE Trans. Ind. Electron."] },
  { issns: ["0278-0062", "1558-254X"], aliases: ["TMI", "IEEE Trans. Med. Imaging"] },
  { issns: ["0018-9545", "1939-9359"], aliases: ["TVT", "IEEE Trans. Veh. Technol."] },
  { issns: ["1063-8210", "1557-9999"], aliases: ["TVLSI", "IEEE Trans. Very Large Scale Integr. Syst."] },
  { issns: ["0278-0070", "1937-4151"], aliases: ["TCAD", "IEEE Trans. Comput.-Aided Des. Integr. Circuits Syst."] },
  { issns: ["1545-5963", "1557-9964"], aliases: ["TCBB", "IEEE/ACM Trans. Comput. Biol. Bioinform."] },
  { issns: ["0018-9448", "1557-9654"], aliases: ["TIT", "IEEE Trans. Inf. Theory"] },
  { issns: ["1053-587X", "1941-0476"], aliases: ["TSP", "IEEE Trans. Signal Process."] },
  { issns: ["1051-8215", "1558-2205"], aliases: ["TCSVT", "IEEE Trans. Circuits Syst. Video Technol."] },
  { issns: ["0920-5691", "1573-1405"], aliases: ["IJCV", "Int. J. Comput. Vis."] },
  { issns: ["0004-3702", "1872-7921"], aliases: ["AIJ", "Artif. Intell."] },
  { issns: ["1076-9757", "1943-5037"], aliases: ["JAIR", "J. Artif. Intell. Res."] },
  { issns: ["0306-4573", "1873-5371"], aliases: ["IPM", "Inf. Process. Manag."] },
  { issns: ["1566-2535", "1872-6305"], aliases: ["INFUS", "Inf. Fusion"] },
  { issns: ["2307-387X"], aliases: ["TACL", "Trans. Assoc. Comput. Linguist."] },
  { issns: ["2041-1723"], aliases: ["Nat Commun", "Nat. Commun."] },
  { issns: ["2045-2322"], aliases: ["Sci Rep", "Sci. Rep."] },
  { issns: ["2522-5839"], aliases: ["NMI", "Nat. Mach. Intell."] },
  { issns: ["0027-8424", "1091-6490"], aliases: ["PNAS"] },
  { issns: ["0018-9219", "1558-2256"], aliases: ["Proc. IEEE", "Proc IEEE"] },
  { issns: ["1066-8888", "0949-877X"], aliases: ["VLDBJ", "VLDB J."] },
  { issns: ["0950-7051", "1872-7409"], aliases: ["KBS", "Knowl.-Based Syst."] },
  { issns: ["0957-4174", "1873-6793"], aliases: ["ESWA", "Expert Syst. Appl."] },
  { issns: ["0020-0255", "1872-6291"], aliases: ["INS", "Inf. Sci."] },
  { issns: ["1553-877X"], aliases: ["COMST", "IEEE Commun. Surv. Tutor."] },
  { issns: ["2327-4662"], aliases: ["IoTJ", "IEEE Internet Things J."] },
  { issns: ["1939-1374"], aliases: ["TSC", "IEEE Trans. Serv. Comput."] },
  { issns: ["2168-7161"], aliases: ["TCC", "IEEE Trans. Cloud Comput."] },
  { issns: ["1552-3098", "1941-0468"], aliases: ["TRO", "IEEE Trans. Robot."] },
  { issns: ["1949-3045"], aliases: ["TAFFC", "IEEE Trans. Affect. Comput."] },
  { issns: ["1361-8415", "1361-8423"], aliases: ["MedIA", "Med. Image Anal."] },
  { issns: ["1384-5810", "1573-756X"], aliases: ["DAMI", "Data Min. Knowl. Discov."] },
  // Ambiguous pair: two distinct journals share "JCST" in the snapshot; both are attached
  // so manual search returns both candidates while automatic matching stays ambiguous without ISSN.
  { issns: ["1000-9000", "1860-4749", "1666-6046", "1666-6038"], aliases: ["JCST"] },
];

const aliasesByISSN = new Map<string, string[]>();
const issnsByAlias = new Map<string, string[]>();

for (const entry of CAS_CURATED_ABBREVIATIONS) {
  const validISSNs = entry.issns
    .map((value) => normalizeISSN(value))
    .filter((value): value is string => Boolean(value));
  for (const issn of validISSNs) {
    const existing = aliasesByISSN.get(issn) || [];
    for (const alias of entry.aliases) {
      if (!existing.includes(alias)) existing.push(alias);
    }
    aliasesByISSN.set(issn, existing);
  }
  for (const alias of entry.aliases) {
    const key = normalizeExactJournalTitle(alias);
    if (!key) continue;
    const existing = issnsByAlias.get(key) || [];
    for (const issn of validISSNs) {
      if (!existing.includes(issn)) existing.push(issn);
    }
    issnsByAlias.set(key, existing);
  }
}

export function getCuratedAliasesForISSN(issn: string): string[] {
  const normalized = normalizeISSN(issn);
  return normalized ? aliasesByISSN.get(normalized) || [] : [];
}

export function getCuratedISSNsForAlias(alias: string): string[] {
  const key = normalizeExactJournalTitle(alias);
  return key ? issnsByAlias.get(key) || [] : [];
}
