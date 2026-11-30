import { describe, it, expect } from "vitest";
import { evaluate } from "../../base44/shared/crs/index.js";
import { HANDBOOK_PASSAGES } from "../../base44/shared/crs/handbookText.js";
import { PARAGRAPH_PAGES, FAQ_PAGES } from "../../base44/shared/crs/handbookIndex.js";
import { refsIn, passagesForRefs, searchHandbook, getPassage } from "../../base44/shared/crs/handbookSearch.js";
import { buildAssistantContext, citedHandbookRefs, selectPassages, buildAssistantPrompt, sanitiseReply, readableAnswer, citationLabel } from "../../base44/shared/crs/assistant.js";

const COUNTRIES = ["CW", "NL", "DE", "FR"].map((c) => ({ country_code: c, country_name: c, is_crs_country: true }));
const CW = {
  settings: { reporting_jurisdiction: "CW", preexisting_cutoff: "2015-12-31", residence_address_test_allowed: true, entity_250k_exemption: true, reporting_currency: "USD" },
  reportableList: { reporting_jurisdiction: "CW", year: 2026, version: "CW-2026-v1", status: "published", jurisdictions: [{ code: "NL" }, { code: "DE" }, { code: "FR" }] },
  countries: COUNTRIES, asOf: "2026-11-19",
};
const passiveInput = () => ({ ...CW,
  account: { id: "a1", tenant_id: "t1", account_holder_type: "entity", account_holder_name: "Test Foundation", account_creation_date: "2020-01-01", year_end_cash_value: 2e6,
    year_end_cash_value_currency: "USD", country_of_incorporation_code: "CW", self_certification_obtained: true, entity_classification: "passive_nfe", notes: "private note" },
  controllingPersons: [{ id: "cp1", full_name: "Anna", control_type: "legal_person_ownership", tax_residencies: [{ country: "DE" }], self_certification_obtained: true, internal_memo: "x" }] });

describe("Handbook text", () => {
  it("has every numbered paragraph, on the page the index gives", () => {
    const paras = HANDBOOK_PASSAGES.filter((p) => p.kind === "paragraph");
    expect(paras).toHaveLength(Object.keys(PARAGRAPH_PAGES).length);
    for (const p of paras) expect(p.page).toBe(PARAGRAPH_PAGES[p.num]);
    expect(HANDBOOK_PASSAGES.filter((p) => p.kind === "faq")).toHaveLength(Object.keys(FAQ_PAGES).length);
  });

  it("paragraph text starts where the Handbook paragraph starts", () => {
    expect(getPassage("¶31").text).toMatch(/^The CRS contains a so-called .look through. provision/);
    expect(getPassage("¶215").text).toMatch(/must presume that it is a Passive NFE/);
    expect(getPassage("¶167").text).not.toMatch(/CRS p\.|Com p\./);
  });
});

describe("Handbook lookup and search", () => {
  it("resolves paragraph ranges, figures, tables and FAQ ranges", () => {
    expect(refsIn("¶196–197, Fig. 8, Table 3, FAQ II-8–9, Part I ¶31")).toEqual(["¶196", "¶197", "Figure 8", "Table 3", "FAQ II-8", "FAQ II-9", "¶31"]);
    expect(refsIn("Ch. 6.4, nonsense")).toEqual([]);
    expect(passagesForRefs(["¶196", "¶196", "¶999"]).map((p) => p.ref)).toEqual(["¶196"]);
  });

  it("finds the controlling-person / Passive NFE paragraphs for a plain question", () => {
    const hits = searchHandbook("why are the controlling persons of a passive NFE looked through?", 8).map((p) => p.ref);
    const nums = hits.filter((r) => r.startsWith("¶")).map((r) => Number(r.slice(1)));
    expect(nums.some((n) => (n >= 141 && n <= 151) || (n >= 194 && n <= 220) || n === 31)).toBe(true);
  });

  it("finds the TIN FAQ", () => {
    expect(searchHandbook("validation of TINs on a self-certification", 6).map((p) => p.ref)).toContain("FAQ II-8");
  });
});

describe("Assistant helpers", () => {
  it("builds an allow-listed context with the step trace and controlling-person results", () => {
    const input = passiveInput();
    const result = evaluate(input);
    const ctx = buildAssistantContext({ input, result });
    expect(ctx.account.notes).toBeUndefined();
    expect(ctx.controlling_persons[0].internal_memo).toBeUndefined();
    expect(ctx.studio_result.outcome).toBe("reportable");
    expect(ctx.studio_result.entity.controlling_person_results[0]).toMatchObject({ name: "Anna", reportable: true });
    expect(ctx.steps.some((s) => s.key === "CP.LOOK_THROUGH")).toBe(true);
  });

  it("selects cited passages first, keeps question hits, and respects the caps", () => {
    const input = passiveInput();
    const result = evaluate(input);
    const cited = passagesForRefs(citedHandbookRefs(result).flatMap(refsIn));
    expect(cited.length).toBeGreaterThan(0);
    const hits = searchHandbook("trust distributions beneficiaries", 5);
    const sel = selectPassages(cited, hits, { limit: 6, budget: 12000 });
    expect(sel.length).toBeLessThanOrEqual(6);
    expect(sel[0].ref).toBe(cited[0].ref);
    expect(sel.some((p) => hits.some((h) => h.ref === p.ref))).toBe(true);
    expect(sel.reduce((s, p) => s + p.text.length, 0)).toBeLessThanOrEqual(12000);
  });

  it("puts facts, excerpts, history and the question in the prompt", () => {
    const input = passiveInput();
    const result = evaluate(input);
    const passages = passagesForRefs(["¶215"]);
    const prompt = buildAssistantPrompt({ context: buildAssistantContext({ input, result }), passages, history: [{ question: "Earlier?", answer: "Earlier answer" }], question: "Why reportable?" });
    expect(prompt).toMatch(/\[¶215\] \(Handbook page 95/);
    expect(prompt).toMatch(/Earlier answer/);
    expect(prompt.trim().endsWith("Why reportable?")).toBe(true);
  });

  it("sanitises the reply: only supplied citations, only valid proposals for open questions", () => {
    const passages = passagesForRefs(["¶215", "FAQ II-8"]);
    const gaps = [{ key: "ENT.STATUS", question: "How is the entity classified?", options: [{ value: "fi", label: "Financial institution" }, { value: "passive_nfe", label: "Passive NFE" }] }];
    const r = sanitiseReply({
      answer: "It is presumed Passive [¶215], see also [¶999] and [Paragraph 215].",
      citations: ["¶215", "¶1", "FAQ II-8"],
      proposed_answers: [
        { gap_key: "ENT.STATUS", value: "passive_nfe", rationale: "No evidence of active status", confidence: 1.4 },
        { gap_key: "ENT.STATUS", value: "fi", rationale: "duplicate" },
        { gap_key: "CP.SELF_CERT", value: "obtained", rationale: "not open" },
      ],
    }, { passages, gaps });
    expect(r.citations.map((c) => c.ref)).toEqual(["¶215", "FAQ II-8"]);
    expect(r.citations[0].page).toBe(97);
    expect(r.proposed_answers).toHaveLength(1);
    expect(r.proposed_answers[0]).toMatchObject({ gap_key: "ENT.STATUS", value: "passive_nfe", label: "Passive NFE", confidence: 1, accepted: false });
    const bad = sanitiseReply({ answer: "x", proposed_answers: [{ gap_key: "ENT.STATUS", value: "maybe", rationale: "" }] }, { passages, gaps });
    expect(bad.proposed_answers).toEqual([]);
    expect(r.answer).not.toMatch(/¶/);
    expect(r.answer).toMatch(/\[\(Handbook paragraph 215, page 95\)\]\(\/HandbookViewer\?page=97\)/);
  });
});

describe("Readable citations (no ¶ on screen)", () => {
  it("turns inline tags into Handbook links with the printed page", () => {
    const out = readableAnswer("below the USD 250,000 threshold [¶189].", [{ ref: "¶189", page: 189 }]);
    expect(out).toBe("below the USD 250,000 threshold [(Handbook paragraph 189, page 187)](/HandbookViewer?page=189).");
  });

  it("converts ranges, FAQs, figures and tables using the Handbook index, and stray ¶ in the text", () => {
    const out = readableAnswer("See [¶196–197], [FAQ II-8], [Figure 8], [Table 3] and ¶215.");
    expect(out).not.toMatch(/¶/);
    expect(out).toMatch(/\[\(Handbook paragraphs 196–197, page 88\)\]\(\/HandbookViewer\?page=90\)/);
    expect(out).toMatch(/\(Handbook FAQ II-8, page 151\)/);
    expect(out).toMatch(/\(Handbook Figure 8, page 64\)/);
    expect(out).toMatch(/\(Handbook Table 3, page 86\)/);
    expect(out).toMatch(/and paragraph 215\./);
  });

  it("is safe to run twice and leaves unknown tags readable", () => {
    const once = readableAnswer("x [¶189] y [¶999]");
    expect(readableAnswer(once)).toBe(once);
    expect(once).toMatch(/\(Handbook paragraph 999\)/);
    expect(citationLabel("¶189")).toBe("Handbook paragraph 189");
  });
});
