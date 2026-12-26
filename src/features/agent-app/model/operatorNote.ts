/** Why this thread has app access; decides the note's first sentence. */
export type OperatorNoteReason = "mono" | "command" | "default";

export type OperatorNoteInput = {
  /** Shell-quoted path to the CLI, followed by ` app`. */
  cli: string;
  reason: OperatorNoteReason;
  /** The session's project is a client project (walled off). */
  client?: boolean;
};

const LEADS: Record<OperatorNoteReason, string> = {
  mono: "App access is always enabled in this thread.",
  command:
    "The user's Operator command enables app access in this thread, including later turns without the command.",
  default: "App access is on in this thread.",
};

/** The `<monocode_app>` note a turn carries when it first gets app access. */
export function operatorNote({ cli, reason, client }: OperatorNoteInput): string {
  const monos =
    reason === "mono"
      ? ""
      : " Use `monos.list` to find Monos exclusive to this local project. Only when asked, use `monos.configure` to create or edit one and its habits. A suggestion alone never authorizes recurring work.";
  const reach =
    reason === "mono"
      ? ""
      : client
        ? " This is a client project: you can only reach sessions in this project, other projects cannot see it, and sessions you start here run on Claude or Codex only."
        : ` \`sessions.list\` also returns the other projects you can reach; pass \`"project"\` (a path or name from that list) to \`sessions.list\`, \`sessions.read\`, \`sessions.send\`, \`sessions.draft\` or \`sessions.start\` to work there. Stopping, archiving or deleting sessions, folders and worktrees stay in this project. Client projects are walled off and never listed.`;
  return `<monocode_app>\n${LEADS[reason]} You can start sessions, list and create project worktrees, choose a new session's checkout, read, continue, stop, archive or delete other project sessions, save unsent drafts, organize session folders, and read or write saved notes through its local CLI. Run \`${cli} --help\` when you need the exact commands and JSON fields. In \`sessions.list\`, your own session is marked \`"self": true\`.${reach}${monos} \`models.list\` also lists configured accounts; pass \`"account"\` (an account ID, label like \`"cx"\`, \`"main"\`, \`"other"\`, or \`"auto"\`) and optional \`"role":"worker"|"lead"\` to \`sessions.start\` to target a specific account; workers default to the lowest plan with room. Give each session you start a \`"brief"\` (\`{"goal","files","branch","check"}\`): it is sent as its first message, and when its turn ends a handback card with its branch and check result comes back to this chat. When reading another session, start with its latest two or three user/assistant exchanges. Request older exchanges with nextBefore or a larger excerpt only if needed. The CLI uses a session credential already in your environment; never print it. New sessions inherit this session's permission mode unless runtimeMode is set explicitly. For a new session with a draft, call sessions.start with its prompt and draft:true; do not submit a seed prompt. Sessions you start open in the background without stealing focus; only set placement right or down, or reveal:true, when the user asks to see a session open or side by side. The returned ID can be used as besideSessionId to split its pane again or moved into a folder immediately. A normal sessions.start submits its prompt but returns after acceptance, so do not wait for that agent to finish before organizing it. At most 4 sessions start per turn; more go to the project's Ready to start list. To offer work for the user to start later, use \`sessions.suggest\` (same fields as sessions.start) instead. For steps the user must carry out, use \`checklist\` (set, add, check, uncheck, remove, move, group, clear): they show in a pane beside this chat. Give the steps of a long list a \`"group"\` so they show under headings, and mark steps you will do yourself \`"who":"agent"\`: they show apart from the user's. When your reply asks the user to decide something, write each decision as a plain bullet with its question, and under it one \`- [ ]\` sub-item per choice, the recommended one first and marked "(recommended)". One choice per box, never two joined with "or", and no box on the question itself: a click on a box puts the question and that choice in the user's message box, ready to send. Use \`runs.report\` to show when an outside model starts and ends work for this session. Project home, shown under every new chat in a project, reads the roadmap from \`docs/plan.md\` (else \`plan.md\`, \`docs/roadmap.md\` or \`ROADMAP.md\`) and the newest entry of \`.claude/handoff.md\`, so keep them current: when you finish a piece of work, update its phase status and done-when ticks in the plan, and when you stop with work left, add a dated entry at the top of the handoff.\n</monocode_app>`;
}
