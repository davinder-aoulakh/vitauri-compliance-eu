import { base44 } from "@/api/base44Client";

// Matches "Are Controlling Persons identified?" (and its variants with trailing punctuation)
const CP_IDENTIFIED_RE = /controlling\s*persons?\b.*identified/i;

/**
 * Yes/No steps asking whether controlling persons have been identified.
 * Identified by their displayed title/question text, not by a fixed step ID.
 */
export const findControllingPersonIdentifiedSteps = (workflow) =>
  (workflow?.steps || []).filter(
    (s) =>
      s.question_type === "yes_no" &&
      CP_IDENTIFIED_RE.test(`${s.step_title || ""} ${s.question_text || ""}`)
  );

/**
 * Number of ControllingPerson records linked to the given account.
 * Scoped query — never loads the full ControllingPerson table.
 */
export const countLinkedControllingPersons = async (accountId) => {
  if (!accountId) return 0;
  try {
    const total = await base44.entities.ControllingPerson.count({ account_id: accountId });
    return typeof total === "number" ? total : 0;
  } catch (error) {
    console.error("Failed to count linked controlling persons:", error);
    return 0;
  }
};