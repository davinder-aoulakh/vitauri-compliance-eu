import { createClientFromRequest } from 'npm:@base44/sdk@0.8.31';
import { evaluate, inputHash, loadStudioInput, isSystemProposal } from '../../shared/crs/index.js';
import { buildAssistantContext, citedHandbookRefs, selectPassages, buildAssistantPrompt, sanitiseReply, ASSISTANT_RESPONSE_SCHEMA, MAX_QUESTION_CHARS } from '../../shared/crs/assistant.js';
import { refsIn, passagesForRefs, searchHandbook } from '../../shared/crs/handbookSearch.js';

// Classification Studio: Handbook assistant. Answers a question about ONE account using the account data, the
// studio's step trace and excerpts of the OECD CRS Implementation Handbook. Saves the Q&A on the account
// (StudioChatMessage) as an audit trail. It may propose answers to open studio questions; nothing is applied here.
//
// Body: { accountId, question, answers? }          ask (answers = unsaved answers on screen)
//    or { action: "mark_accepted", messageId, gapKey }   record that a proposed answer was used

const ROLES = ['tenant_admin', 'tenant_supervisor', 'tenant_user'];

class Refused extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (!ROLES.includes(user.app_role) || !user.tenant_id) throw new Refused('Only tenant users can use the Handbook assistant.', 403);
    const db = base44.asServiceRole.entities;
    const body = await req.json().catch(() => ({}));

    const tenant = (await db.Tenant.filter({ id: user.tenant_id }))[0];
    if (tenant?.enabled_features?.classification_studio !== true) throw new Refused('The Classification Studio is not switched on.', 403);

    // ---- Record that a proposal was used ---------------------------------------------------------------------
    if (body.action === 'mark_accepted') {
      const msg = (await db.StudioChatMessage.filter({ id: String(body.messageId || '') }))[0];
      if (!msg || msg.tenant_id !== user.tenant_id) throw new Refused('Message not found', 404);
      const proposed = (msg.proposed_answers || []).map((p) => (p.gap_key === body.gapKey && !p.accepted ? { ...p, accepted: true, accepted_by: user.email, accepted_at: new Date().toISOString() } : p));
      await db.StudioChatMessage.update(msg.id, { proposed_answers: proposed });
      return Response.json({ ok: true });
    }

    // ---- Ask ---------------------------------------------------------------------------------------------------
    const accountId = String(body.accountId || '');
    const question = String(body.question || '').trim().slice(0, MAX_QUESTION_CHARS);
    if (!accountId || !question) throw new Refused('accountId and question are required.');
    const account = (await db.Account.filter({ id: accountId }))[0];
    if (!account || account.tenant_id !== user.tenant_id) throw new Refused('Account not found', 404);

    const { input } = await loadStudioInput(db, account);
    if (input.settings?.ai_assistant_enabled === false) throw new Refused('The Handbook assistant is switched off in the studio settings.', 403);

    const screen = body.answers && typeof body.answers === 'object' ? body.answers : {};
    const answers = { ...(input.evidence?.draft_gap_answers || {}), ...screen };
    const result = evaluate(input, answers);

    const decisions = (await db.ClassificationDecision.filter({ target_id: account.id, target_type: 'account' }, '-sequence', 50)).filter((d) => d.tenant_id === account.tenant_id);
    const confirmedDecision = decisions.find((d) => d.status === 'confirmed') || null;
    const changeCase = confirmedDecision
      ? (await db.ChangeCase.filter({ account_id: account.id }, '-detected_at', 10)).find((c) => c.tenant_id === account.tenant_id && (c.status === 'open' || c.status === 'overdue')) || null
      : null;
    const history = (await db.StudioChatMessage.filter({ account_id: account.id }, '-created_date', 6)).filter((m) => m.tenant_id === account.tenant_id).reverse();

    // Handbook excerpts: what the studio's steps cite, plus the best matches for the question.
    const cited = passagesForRefs(citedHandbookRefs(result).flatMap(refsIn));
    const hits = searchHandbook(`${question} ${result.entity?.status ? String(result.entity.status).replace('_', ' ') : ''}`, 8);
    const passages = selectPassages(cited, hits);

    const context = buildAssistantContext({ input, result, confirmedDecision, changeCase });
    const prompt = buildAssistantPrompt({ context, passages, history, question });
    const llm = await base44.asServiceRole.integrations.Core.InvokeLLM({ prompt, response_json_schema: ASSISTANT_RESPONSE_SCHEMA });
    if (!llm) throw new Refused('The AI service did not return an answer. Please try again.', 502);
    const reply = sanitiseReply(llm, { passages, gaps: result.gaps || [] });

    const saved = await db.StudioChatMessage.create({
      tenant_id: account.tenant_id,
      account_id: account.id,
      asked_by: user.email,
      asked_by_name: user.full_name || '',
      question,
      answer: reply.answer,
      citations: reply.citations,
      data_points: reply.data_points,
      proposed_answers: reply.proposed_answers,
      outcome_at_time: result.outcome?.status || '',
      input_hash: await inputHash(input),
      engine_version: result.engine_version || '',
      rule_pack_version: result.rule_pack_version || '',
      excerpt_refs: passages.map((p) => p.ref),
    });
    return Response.json({ message: saved });
  } catch (error) {
    if (error instanceof Refused) return Response.json({ error: error.message }, { status: error.status });
    console.error('studioAskHandbook error', error);
    return Response.json({ error: error?.message || String(error) }, { status: 500 });
  }
});
