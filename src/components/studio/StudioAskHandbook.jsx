import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { BookOpen, ChevronDown, ChevronUp, Loader2, MessageSquareText, Send, Sparkles } from "lucide-react";
import { deglyph, handbookViewerLink, printedPage } from "../../../base44/shared/crs/references.js";
import { citationLabel, readableAnswer } from "../../../base44/shared/crs/assistant.js";

// Handbook links in answers open in a new tab, so the studio keeps its place.
const MD_COMPONENTS = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer" className="text-teal-800 underline decoration-dotted hover:decoration-solid">{children}</a>,
};

const OUTCOME_WORD = { reportable: "reportable", non_reportable: "non-reportable", undocumented: "undocumented", excluded: "excluded", pending: "still open" };
const STATUS_WORD = { passive_nfe: "a Passive NFE", active_nfe: "an Active NFE", fi: "a financial institution" };

// Readable references in plain text (no Markdown links): "[¶189]" → "(Handbook paragraph 189, page 187)".
const plainText = (text) => deglyph(readableAnswer(String(text || "")).replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"));

const errorText = (err) => err?.response?.data?.error || err?.data?.error || err?.message || String(err);

/** Starter questions that fit this account's result. */
function starters({ account, outcome, entity, gaps, hasChange }) {
  const list = [`Why is this account ${OUTCOME_WORD[outcome?.status] || "classified this way"}?`];
  if (account?.account_holder_type === "entity" && entity?.status) list.push(`Why is the entity ${STATUS_WORD[entity.status] || "classified this way"}?`);
  if (account?.account_holder_type === "entity" && (entity?.controlling_persons || []).length) list.push("Which controlling persons are reportable, and why?");
  if (gaps?.length) list.push("What is still needed to finish this classification, and what should I answer?");
  if (hasChange) list.push("What changed since the confirmed decision, and what should I do?");
  return list.slice(0, 4);
}

/**
 * Handbook assistant: per-account AI chat that explains the classification using the account data, the studio's
 * decision path and excerpts of the CRS Implementation Handbook. Every Q&A is saved on the account.
 * Proposed answers for open questions are applied only when the person clicks "Use this".
 */
export default function StudioAskHandbook({ account, live, answers, hasChange, canAct, onUseProposal }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(true);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState("");
  const endRef = useRef(null);
  const key = ["studio-chat", account.id];

  const { data: messages = [], isLoading } = useQuery({
    queryKey: key,
    queryFn: async () => (await base44.entities.StudioChatMessage.filter({ account_id: account.id }, "created_date", 100)),
  });

  useEffect(() => { if (open) endRef.current?.scrollIntoView({ block: "nearest" }); }, [messages.length, asking, open]);

  const ask = async (text) => {
    const q = String(text || "").trim();
    if (!q || asking) return;
    setAsking(true); setPendingQuestion(q); setQuestion("");
    try {
      const res = await base44.functions.invoke("studioAskHandbook", { accountId: account.id, question: q, answers });
      if (res?.data?.error) throw new Error(res.data.error);
      const msg = res?.data?.message;
      if (msg) qc.setQueryData(key, (list = []) => [...list, msg]);
      else await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      setQuestion(q);
      toast.error(`The Handbook assistant couldn't answer: ${errorText(e)}`);
    } finally {
      setAsking(false); setPendingQuestion("");
    }
  };

  const applyProposal = async (msg, p) => {
    onUseProposal?.(p);
    qc.setQueryData(key, (list = []) => list.map((m) => (m.id === msg.id ? { ...m, proposed_answers: (m.proposed_answers || []).map((x) => (x.gap_key === p.gap_key ? { ...x, accepted: true } : x)) } : m)));
    try { await base44.functions.invoke("studioAskHandbook", { action: "mark_accepted", messageId: msg.id, gapKey: p.gap_key }); } catch (e) { console.error(e); }
  };

  const openGapKeys = new Set((live?.gaps || []).map((g) => g.key));
  const chips = starters({ account, outcome: live?.outcome, entity: live?.entity, gaps: live?.gaps, hasChange });

  return (
    <div className="rounded-lg border border-teal-200 bg-teal-50/40">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center gap-2 px-3 py-2.5 text-left">
        <MessageSquareText className="w-4 h-4 text-teal-700" />
        <span className="text-sm font-semibold text-slate-800">Ask about this classification</span>
        <Badge variant="outline" className="text-[10px] border-teal-300 text-teal-800">Handbook assistant · AI</Badge>
        {messages.length > 0 && <span className="text-xs text-slate-500">{messages.length} question{messages.length === 1 ? "" : "s"}</span>}
        <span className="ml-auto text-slate-500">{open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}</span>
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-3">
          <p className="text-[11px] text-slate-600">
            Answers are AI explanations based on this account's data, the studio's decision path and excerpts of the OECD CRS Implementation Handbook. The studio's rules decide the result. Questions and answers are kept on the account.
          </p>

          {isLoading ? <p className="text-xs text-slate-500 flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" />Loading the conversation…</p> : (
            <div className="space-y-3 max-h-[28rem] overflow-y-auto pr-1">
              {messages.map((m) => (
                <div key={m.id} className="space-y-1.5">
                  <div className="flex justify-end">
                    <div className="max-w-[85%] rounded-lg bg-slate-800 text-white px-3 py-2 text-sm whitespace-pre-wrap break-words">{m.question}</div>
                  </div>
                  <p className="text-[10px] text-slate-500 text-right">{m.asked_by_name || m.asked_by} · {m.created_date ? new Date(m.created_date).toLocaleString() : ""}{m.outcome_at_time ? ` · result then: ${OUTCOME_WORD[m.outcome_at_time] || m.outcome_at_time}` : ""}</p>
                  <div className="rounded-lg bg-white border px-3 py-2">
                    <div className="text-sm prose prose-sm prose-slate max-w-none break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
                      <ReactMarkdown components={MD_COMPONENTS}>{readableAnswer(m.answer || "", m.citations)}</ReactMarkdown>
                    </div>
                    {(m.citations || []).length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 mt-2 pt-2 border-t">
                        <BookOpen className="w-3.5 h-3.5 text-slate-500" />
                        {m.citations.map((c) => (
                          <a key={c.ref} href={handbookViewerLink(c.page)} target="_blank" rel="noreferrer"
                            className="text-[11px] rounded border border-slate-300 px-1.5 py-0.5 text-teal-800 hover:bg-teal-50">
                            {citationLabel(c.ref).replace(/^Handbook /, "")}, page {printedPage(c.page)}
                          </a>
                        ))}
                      </div>
                    )}
                    {(m.proposed_answers || []).length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {m.proposed_answers.map((p) => {
                          const stillOpen = openGapKeys.has(p.gap_key);
                          return (
                            <div key={p.gap_key} className="rounded border border-violet-200 bg-violet-50 px-2.5 py-2 text-xs space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <Sparkles className="w-3.5 h-3.5 text-violet-700" />
                                <span className="text-slate-700">{p.question}</span>
                                <span className="font-semibold text-violet-900">→ {p.label}</span>
                                {p.confidence != null && <span className="text-slate-500">{Math.round(p.confidence * 100)}% confident</span>}
                              </div>
                              {p.rationale && <p className="text-slate-600">{plainText(p.rationale)}</p>}
                              {p.accepted ? <Badge variant="outline" className="text-[10px] border-violet-300 text-violet-800">Used{p.accepted_by ? ` by ${p.accepted_by}` : ""}</Badge>
                                : stillOpen && canAct ? (
                                  <Button size="sm" className="h-7 text-xs bg-violet-700 hover:bg-violet-800" onClick={() => applyProposal(m, p)}>Use this</Button>
                                ) : <span className="text-[11px] text-slate-500">{stillOpen ? "Read-only: only a tenant user can apply it." : "This question is no longer open."}</span>}
                            </div>
                          );
                        })}
                        <p className="text-[10px] text-slate-500">You decide: a proposal is only used if you choose it, and it is saved with the answers.</p>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {asking && (
                <div className="space-y-1.5">
                  <div className="flex justify-end"><div className="max-w-[85%] rounded-lg bg-slate-800 text-white px-3 py-2 text-sm whitespace-pre-wrap break-words">{pendingQuestion}</div></div>
                  <div className="rounded-lg bg-white border px-3 py-2 text-xs text-slate-500 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" />Reading the account and the Handbook…</div>
                </div>
              )}
              <div ref={endRef} />
            </div>
          )}

          {!canAct && <p className="text-[11px] text-slate-500">Read-only: only users of this organisation can ask questions.</p>}

          {canAct && !asking && (
            <div className="flex flex-wrap gap-1.5">
              {chips.map((c) => (
                <button key={c} type="button" onClick={() => ask(c)} className="text-[11px] rounded-full border border-teal-300 bg-white px-2.5 py-1 text-teal-900 hover:bg-teal-50">{c}</button>
              ))}
            </div>
          )}

          {canAct && <div className="flex gap-2 items-end">
            <Textarea value={question} onChange={(e) => setQuestion(e.target.value)} rows={2} maxLength={2000} disabled={asking}
              placeholder="Ask why this account is classified this way, what a Handbook paragraph means for it, or what is missing…"
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(question); } }} className="text-sm bg-white" />
            <Button onClick={() => ask(question)} disabled={asking || !question.trim()} className="bg-teal-700 hover:bg-teal-800">
              {asking ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </Button>
          </div>}
        </div>
      )}
    </div>
  );
}
