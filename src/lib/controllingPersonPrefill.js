import { base44 } from "@/api/base44Client";

// Matches "Are Controlling Persons identified?" (and its variants with trailing punctuation)
const CP_IDENTIFIED_RE = /controlling\s*persons?\b.*identified/i;

/**
 * Yes/No steps asking whether controlling persons have been identified.
 * Identified by their displayed title/question text, not by a fixed step ID,
 * so every workflow variant is covered.
 */
export const findControllingPersonIdentifiedSteps = (workflow) =>
  (workflow?.steps || []).filter(
    (s) =>
      s.question_type === "yes_no" &&
      CP_IDENTIFIED_RE.test(`${s.step_title || ""} ${s.question_text || ""}`)
  );

/**
 * Number of ControllingPerson records linked to the given account.
 * Same account-scoped query the controlling-person lists use.
 * Throws when the lookup fails — a failed lookup must never look like "no persons".
 */
export const getLinkedControllingPersonCount = async (accountId) => {
  if (!accountId) return 0;
  const rows = await base44.entities.ControllingPerson.filter({ account_id: accountId });
  return Array.isArray(rows) ? rows.length : 0;
};

/**
 * Answers to auto-fill on the controlling-person identification steps of a workflow.
 * Returns the prefill map plus the step IDs it covers, so callers can keep those
 * steps editable (never locked) while still protecting the answer from navigation clears.
 */
export const computeControllingPersonPrefill = async (workflow, accountId) => {
  const steps = findControllingPersonIdentifiedSteps(workflow);
  const stepIds = steps.map((s) => s.step_id);
  if (!stepIds.length) return { prefill: {}, stepIds: [] };

  const count = await getLinkedControllingPersonCount(accountId);
  const prefill = {};
  if (count > 0) stepIds.forEach((id) => { prefill[id] = "YES"; });
  return { prefill, stepIds };
};

/**
 * Merges auto-filled values into the answers without overwriting anything the
 * user has already answered (or a draft restored from a saved session).
 */
export const mergePrefillIfEmpty = (answers, prefill) => {
  const next = { ...answers };
  Object.entries(prefill || {}).forEach(([stepId, value]) => {
    const current = next[stepId];
    if (current === undefined || current === null || current === "") next[stepId] = value;
  });
  return next;
};