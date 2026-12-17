// Classification Studio — Handbook assistant: pure helpers (no I/O). Used by the studioAskHandbook backend function.
// The assistant explains the studio's result for one account using the account data, the engine's step trace and
// excerpts of the OECD CRS Implementation Handbook. It may propose answers to OPEN studio questions; the person accepts
// them on screen. It never changes data or decisions.

import { PARAGRAPH_PAGES, FIGURE_PAGES, TABLE_PAGES, FAQ_PAGES } from "./handbookIndex.js";
import { deglyph, handbookViewerLink, printedPage } from "./references.js";

const ACCOUNT_FIELDS = [
  "account_number", "account_type", "account_holder_type", "account_holder_name", "first_name", "last_name", "account_holder_entity_type",
  "account_creation_date", "is_pre_existing", "status", "non_reportable_exception_type", "potential_exception_type", "country_of_residence",
  "country_of_incorporation", "country_of_incorporation_code", "tax_residencies", "multiple_residencies", "current_address", "account_holder_address",
  "current_phone", "date_of_birth", "self_certification_obtained", "self_certification_date", "year_end_cash_value", "year_end_cash_value_currency",
  "entity_classification", "crs_entity_classification", "type_of_financial_institution", "gross_income_from_financial_assets",
  "entity_managed_by_asset_manager", "entity_managed_by_fiduciary_trust", "reportability_status", "reportability_reason",
  "account_holder_is_alive", "account_holder_deceased_during_period",
];
const CP_FIELDS = ["full_name", "first_name", "last_name", "control_type", "ownership_percentage", "tax_residencies", "country_of_residence", "country_of_residence_code", "self_certification_obtained", "is_reportable"];
const BENEFICIARY_FIELDS = ["full_name", "first_name", "last_name", "tax_residencies", "country_of_residence", "reportability_status"];
const EVIDENCE_FIELDS = ["crs_indicia", "hold_mail_only", "documentary_evidence", "rm_attestations", "self_cert_detail", "entity_status", "trust_parties", "joint_holders", "trust_distributions"];

const empty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && !empty(o[k])).map((k) => [k, o[k]]));

export const MAX_QUESTION_CHARS = 2000;
export const PASSAGE_LIMIT = 14;
export const PASSAGE_CHAR_BUDGET = 30000;

/** Compact, allow-listed facts about the account and the studio's reasoning. */
export function buildAssistantContext({ input, result, confirmedDecision = null, changeCase = null }) {
  const account = input?.account || {};
  return {
    reporting_jurisdiction: result?.reporting_jurisdiction || input?.settings?.reporting_jurisdiction || "",
    reportable_list_version: result?.reportable_list_version || "",
    rule_pack_version: result?.rule_pack_version || "",
    account: pick(account, ACCOUNT_FIELDS),
    controlling_persons: (input?.controllingPersons || []).map((c) => pick(c, CP_FIELDS)),
    beneficiaries: (input?.beneficiaries || []).map((b) => pick(b, BENEFICIARY_FIELDS)),
    studio_evidence: pick(input?.evidence || {}, EVIDENCE_FIELDS),
    studio_result: {
      outcome: result?.outcome?.status,
      reportable_jurisdictions: result?.outcome?.jurisdictions || [],
      reportable_persons: result?.outcome?.persons || [],
      reason: result?.outcome?.reason || "",
      entity: result?.entity ? { status: result.entity.status, look_through: result.entity.look_through, why: result.entity.reason, controlling_person_results: (result.entity.cp_results || []).map((c) => ({ name: c.name, role: c.role, residences: c.residences, looked_through: c.looked_through, reportable: c.reportable, reason: c.reason })) } : undefined,
    },
    steps: (result?.steps || []).filter((s) => !s.gap).map((s) => ({ key: s.key, question: s.question, answer: s.answer, source: s.source, evidence: s.evidence || "", crs_ref: s.crs_ref || "", handbook_ref: s.hb_ref || "" })),
    open_questions: (result?.gaps || []).map((g) => ({ gap_key: g.key, question: g.question, help: g.help || "", options: (g.options || []).map((o) => ({ value: o.value, label: o.label })), crs_ref: g.crs_ref || "", handbook_ref: g.hb_ref || "" })),
    confirmed_decision: confirmedDecision ? { number: confirmedDecision.sequence, outcome: confirmedDecision.outcome, jurisdictions: confirmedDecision.reportable_jurisdictions || [], decided_at: confirmedDecision.decided_at, decided_by: confirmedDecision.decided_by, reason: confirmedDecision.reason || "" } : null,
    open_change: changeCase ? { status: changeCase.status, trigger: changeCase.trigger, due_date: changeCase.due_date, changed_fields: (changeCase.changed_fields || []).slice(0, 20) } : null,
  };
}

/** The Handbook references cited by the studio's steps and open questions, most relevant first. */
export function citedHandbookRefs(result) {
  const steps = [...(result?.gaps || []), ...(result?.steps || []).filter((s) => !s.gap).reverse()];
  return [...new Set(steps.map((s) => s.hb_ref).filter(Boolean))];
}

/** Cited passages first, then search hits, without duplicates, within the passage and character budget. */
export function selectPassages(cited = [], hits = [], { limit = PASSAGE_LIMIT, budget = PASSAGE_CHAR_BUDGET } = {}) {
  const out = []; const seen = new Set(); let used = 0;
  // Interleave so search hits for the person's own question are never crowded out entirely by citations.
  const queue = [];
  const c = [...cited]; const h = [...hits];
  while (c.length || h.length) {
    if (c.length) queue.push(c.shift());
    if (c.length) queue.push(c.shift());
    if (h.length) queue.push(h.shift());
  }
  for (const p of queue) {
    if (!p || seen.has(p.ref)) continue;
    const text = p.text.length > 3500 ? `${p.text.slice(0, 3500)} …` : p.text;
    if (out.length >= limit || used + text.length > budget) continue;
    seen.add(p.ref); used += text.length;
    out.push({ ...p, text });
  }
  return out;
}

export const ASSISTANT_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string", description: "The answer in Markdown. Cite Handbook excerpts inline as [¶123], [FAQ II-8], [Figure 8] or [Table 3]." },
    citations: { type: "array", items: { type: "string" }, description: "Every excerpt ref used, exactly as given (e.g. \"¶196\", \"FAQ II-8\")." },
    data_points: { type: "array", items: { type: "string" }, description: "Account fields or studio steps the answer relies on (e.g. \"entity_classification\", \"CP.RESIDENCE\")." },
    proposed_answers: {
      type: "array",
      description: "Only when the person asks for help with an OPEN question and the facts clearly support one of its options.",
      items: { type: "object", properties: { gap_key: { type: "string" }, value: { type: "string" }, rationale: { type: "string" }, confidence: { type: "number" } }, required: ["gap_key", "value", "rationale"] },
    },
  },
  required: ["answer", "citations"],
};

/** The prompt for one question. history: earlier messages for this account, oldest first ({question, answer}). */
export function buildAssistantPrompt({ context, passages, history = [], question }) {
  const excerpts = passages.map((p) => `[${p.ref}] (Handbook page ${p.page - 2}${p.section ? ` · ${p.section}` : ""})\n${p.text}`).join("\n\n");
  const past = history.slice(-6).map((m) => `Q: ${m.question}\nA: ${String(m.answer || "").slice(0, 1500)}`).join("\n\n");
  return `You are the Handbook assistant in a CRS Classification Studio. You help a compliance officer understand how ONE financial account is classified under the OECD Common Reporting Standard (CRS).

How to answer:
- Base every statement on (1) the ACCOUNT FACTS AND STUDIO RESULT below and (2) the HANDBOOK EXCERPTS below. Do not rely on outside knowledge of the Handbook.
- Explain the studio's reasoning step by step where useful: which data led to which answer, and why the Handbook leads to the result.
- Cite the excerpts you use inline, exactly as labelled, e.g. [¶196] or [FAQ II-8]. Only cite excerpts that are listed below. List them in "citations".
- If the excerpts do not cover the question, say so plainly and do not guess. Local law of the reporting jurisdiction may add rules; say so when relevant.
- If the data looks incomplete, inconsistent or would change the result, point it out and say which field.
- Never invent documents, self-certifications, dates, statements or residences that are not in the facts.
- The studio's rules decide the classification. Do not claim the result is wrong; you may say which data, if corrected, would change it.
- "proposed_answers": only for the OPEN QUESTIONS listed in the facts, only when the person asks for help with them (or asks what to answer), only with a value from that question's options, and only when the facts clearly support it. Otherwise return an empty list. A wrong answer can hide a reportable account, so be conservative.
- Answer in the language of the question. Be concise: short paragraphs or bullet points, no more than about 300 words unless asked for detail.

ACCOUNT FACTS AND STUDIO RESULT (JSON):
${JSON.stringify(context)}

HANDBOOK EXCERPTS (OECD CRS Implementation Handbook, 2nd edition):
${excerpts || "(none)"}
${past ? `\nEARLIER IN THIS CONVERSATION:\n${past}\n` : ""}
QUESTION:
${question}`;
}

/** Keep only citations to supplied excerpts and proposals for open questions with a valid option; add pages. */
export function sanitiseReply(reply, { passages = [], gaps = [] } = {}) {
  const byRef = new Map(passages.map((p) => [p.ref, p]));
  const norm = (r) => String(r || "").trim().replace(/^\[|\]$/g, "").replace(/^(?:para(?:graph)?\.?\s*|§\s*)(\d+)$/i, "¶$1").replace(/^¶\s+/, "¶");
  const answer = String(reply?.answer || "").trim();
  const mentioned = [...answer.matchAll(/\[([^\]]{1,20})\]/g)].map((m) => norm(m[1]));
  const citations = [...new Set([...(reply?.citations || []).map(norm), ...mentioned])].filter((r) => byRef.has(r))
    .map((r) => ({ ref: r, page: byRef.get(r).page }));
  const gapByKey = new Map(gaps.map((g) => [g.key, g]));
  const proposed = [];
  for (const p of reply?.proposed_answers || []) {
    const g = gapByKey.get(p?.gap_key);
    if (!g) continue;
    const opt = (g.options || []).find((o) => String(o.value) === String(p.value));
    if (!opt || proposed.some((x) => x.gap_key === g.key)) continue;
    const confidence = Number(p.confidence);
    proposed.push({ gap_key: g.key, question: g.question, value: String(opt.value), label: opt.label || String(opt.value), rationale: String(p.rationale || "").slice(0, 1000), confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : null, accepted: false });
  }
  const data_points = [...new Set((reply?.data_points || []).map((d) => String(d).slice(0, 80)))].slice(0, 20);
  return { answer: readableAnswer(answer, citations) || "I couldn't produce an answer. Please rephrase the question.", citations, data_points, proposed_answers: proposed };
}

/** "¶189" → "Handbook paragraph 189"; also ranges, FAQs, figures and tables. */
export function citationLabel(ref) {
  let m;
  const r = String(ref || "").trim();
  if ((m = r.match(/^¶\s*(\d+)\s*[–-]\s*(\d+)$/))) return `Handbook paragraphs ${m[1]}–${m[2]}`;
  if ((m = r.match(/^¶\s*(\d+)$/))) return `Handbook paragraph ${m[1]}`;
  if ((m = r.match(/^FAQ\s+(.+)$/i))) return `Handbook FAQ ${m[1]}`;
  if ((m = r.match(/^(Figure|Table)\s+(\d+)$/i))) return `Handbook ${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}`;
  return deglyph(r);
}

/** PDF page of a citation ref, from the saved citations or the Handbook index. */
function pageOf(ref, pages) {
  if (pages.has(ref)) return pages.get(ref);
  let m;
  if ((m = ref.match(/^¶\s*(\d+)/))) return PARAGRAPH_PAGES[Number(m[1])] || null;
  if ((m = ref.match(/^FAQ\s+(.+)$/i))) return FAQ_PAGES[m[1]] || null;
  if ((m = ref.match(/^Figure\s+(\d+)$/i))) return FIGURE_PAGES[Number(m[1])] || null;
  if ((m = ref.match(/^Table\s+(\d+)$/i))) return TABLE_PAGES[Number(m[1])] || null;
  return null;
}

/**
 * Turn the model's inline tags ([¶189], [¶196–197], [FAQ II-8], [Figure 8], [Table 3]) into readable Markdown links
 * "(Handbook paragraph 189, page 187)" that open the Handbook viewer, and replace any other ¶ with words.
 * Safe to run more than once, and on answers saved before this existed.
 */
export function readableAnswer(answer, citations = []) {
  if (!answer) return answer;
  const pages = new Map((citations || []).map((c) => [c.ref, c.page]));
  const TAG = /\[(¶\s*\d+(?:\s*[–-]\s*\d+)?|FAQ\s+[IVX]+[A-E]?-\d+|Figure\s+\d+|Table\s+\d+)\](?!\()/gi;
  const out = String(answer).replace(TAG, (_, ref) => {
    const r = ref.replace(/^¶\s+/, "¶");
    const page = pageOf(r, pages);
    const label = page ? `${citationLabel(r)}, page ${printedPage(page)}` : citationLabel(r);
    const link = page ? handbookViewerLink(page) : null;
    return link ? `[(${label})](${link})` : `(${label})`;
  });
  return deglyph(out);
}
