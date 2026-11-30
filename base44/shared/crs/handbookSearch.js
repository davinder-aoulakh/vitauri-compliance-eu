// Classification Studio — look up and search the Handbook text (backend only: it imports the full Handbook text).
import { HANDBOOK_PASSAGES } from "./handbookText.js";

const BY_REF = new Map(HANDBOOK_PASSAGES.map((p) => [p.ref, p]));

/** Passage refs named in a Handbook reference string such as "¶196–197, Fig. 8, Table 3, FAQ II-9–11, Part I ¶31". */
export function refsIn(hbRef) {
  const out = [];
  for (const raw of String(hbRef || "").split(/\s*,\s*/).filter(Boolean)) {
    const part = raw.trim();
    let m;
    if ((m = part.match(/¶\s*(\d+)(?:\s*[–-]\s*(\d+))?$/))) {
      const from = Number(m[1]); const to = Math.min(m[2] ? Number(m[2]) : from, from + 8);
      for (let n = from; n <= to; n++) out.push(`¶${n}`);
    } else if ((m = part.match(/^Fig(?:ure|\.)?\s*(\d+)$/i))) out.push(`Figure ${m[1]}`);
    else if ((m = part.match(/^Table\s*(\d+)$/i))) out.push(`Table ${m[1]}`);
    else if ((m = part.match(/^FAQ\s*([IVX]+[A-E]?)\s*-\s*(\d+)(?:\s*[–-]\s*(\d+))?$/))) {
      const from = Number(m[2]); const to = Math.min(m[3] ? Number(m[3]) : from, from + 4);
      for (let n = from; n <= to; n++) out.push(`FAQ ${m[1]}-${n}`);
    }
  }
  return out.filter((r) => BY_REF.has(r));
}

/** The passages for a list of refs (unknown refs are skipped, order kept, no duplicates). */
export function passagesForRefs(refs) {
  const seen = new Set();
  return refs.filter((r) => !seen.has(r) && seen.add(r) && BY_REF.has(r)).map((r) => BY_REF.get(r));
}

export const getPassage = (ref) => BY_REF.get(ref) || null;

// ---- Keyword search (BM25) ---------------------------------------------------------------------------------------
const STOP = new Set("a an and are as at be by for from has have if in is it its may must not of on or that the this to under was were which with will would can any all such other than been their there these those also into only where when who whom what how why does do".split(" "));
// Phrases users type → the Handbook's own words.
const SYNONYMS = [
  [/\bpassive\s+nfes?\b/g, "passive nfe non financial entity"],
  [/\bactive\s+nfes?\b/g, "active nfe non financial entity"],
  [/\bcontrolling\s+persons?\b|\bcps?\b|\bubos?\b|\bbeneficial\s+owners?\b/g, "controlling persons"],
  [/\blook[\s-]?through\b/g, "look through controlling persons passive nfe"],
  [/\btype\s*\(?b\)?\b/g, "investment entity managed by financial institution"],
  [/\bspf\b|\bfoundation\b/g, "foundation trust"],
  [/\bself[\s-]?cert(ification)?s?\b/g, "self-certification"],
  [/\bundocumented\b/g, "undocumented account"],
  [/\bhigh[\s-]?value\b/g, "high value account 1000000"],
  [/\blow(er)?[\s-]?value\b/g, "lower value account"],
  [/\bfi\b/g, "financial institution"],
  [/\btin\b/g, "taxpayer identification number tin"],
];

const tokenize = (text) => String(text || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]/g, " ").split(/[\s-]+/)
  .filter((t) => t.length > 1 && !STOP.has(t)).map((t) => (t.length > 4 ? t.replace(/(ies|es|s)$/, "") : t));

const DOCS = HANDBOOK_PASSAGES.map((p) => {
  const tokens = tokenize(`${p.section} ${p.text}`);
  const tf = new Map();
  for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
  return { p, tf, len: tokens.length };
});
const AVG_LEN = DOCS.reduce((s, d) => s + d.len, 0) / DOCS.length;
const DF = new Map();
for (const d of DOCS) for (const t of d.tf.keys()) DF.set(t, (DF.get(t) || 0) + 1);

export function expandQuery(query) {
  let q = String(query || "").toLowerCase();
  for (const [re, add] of SYNONYMS) if (re.test(q)) q += ` ${add}`;
  return q;
}

/** The k passages that best match a free-text query (BM25 over paragraph, FAQ, figure and table text). */
export function searchHandbook(query, k = 6, { kinds } = {}) {
  const terms = [...new Set(tokenize(expandQuery(query)))];
  if (!terms.length) return [];
  const N = DOCS.length; const k1 = 1.4; const b = 0.75;
  const scored = [];
  for (const d of DOCS) {
    if (kinds && !kinds.includes(d.p.kind)) continue;
    let score = 0;
    for (const t of terms) {
      const f = d.tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (N - DF.get(t) + 0.5) / (DF.get(t) + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / AVG_LEN)));
    }
    if (score > 0) scored.push({ p: d.p, score: d.p.kind === "paragraph" ? score : score * 0.85 });
  }
  return scored.sort((a, b2) => b2.score - a.score).slice(0, k).map((s) => s.p);
}
