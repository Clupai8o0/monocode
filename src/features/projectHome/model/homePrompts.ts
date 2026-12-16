/**
 * Starter prompts behind project home's empty states. They open in a new
 * chat's composer, unsent, so the user can edit them before sending.
 */

export const SUGGEST_TASKS_PROMPT = [
  "Look at this project (its plan in docs/plan.md if there is one, the README, open TODOs and recent commits) and work out the next 3 to 5 pieces of work.",
  "Don't start them. Add each one to project home's Ready to start list with sessions.suggest: a short title and a prompt another session can follow on its own.",
  "Then tell me in one line per task what you suggested and why.",
].join("\n\n");

/**
 * Asks for a roadmap table. With `existing` (the plan file project home found
 * without a table, relative to the project), the table goes into that file,
 * so the agent doesn't start a second plan beside it.
 */
export function createPlanPrompt(existing?: string): string {
  const where = existing
    ? `Add a roadmap table to ${existing} (keep what is already there), so project home can show it.`
    : "Write a roadmap for this project in docs/plan.md, so project home can show it.";
  return [
    where,
    "Read the code, README and recent commits first. Then add a Markdown table with these columns:",
    "| Phase | What | Done when | Status |",
    "- Phase: a short name.",
    "- What: one sentence on what it delivers.",
    '- Done when: checks separated by "; ", with ✓ in front of the ones already met.',
    "- Status: Not started, In progress, Built, Blocked or Done. Add a short note in brackets if useful.",
    "Keep it to the phases that matter, in the order they should happen, and show me the table before you write the file.",
  ].join("\n");
}
