import type { Block } from "../../sessions/model/session";
import { monoLook, type Mono, type MonoProject } from "../model/mono";
import { COACH_MONO } from "../starters/coachMono";
import { FIXER_MONO } from "../starters/fixerMono";
import { KICKOFF_MONO } from "../starters/kickoffMono";
import { starterMonoId } from "../starters/starterMono";
import { SWEEP_MONO } from "../starters/sweepMono";

/** One bubble above a Mono's input. */
export type MonoAsk = {
  label: string;
  /** Put in the input, unsent. One ending in a space is for the user to finish. */
  prompt: string;
};

type Asks = (project: string) => MonoAsk[];

const FIXER: Asks = (project) => [
  { label: "Fix a bug", prompt: `Fix this bug in ${project}${project ? ": " : ""}` },
  {
    label: "Review the code",
    prompt: `Don’t change anything yet. Look for bugs in ${project}`,
  },
  { label: "Fix a merge conflict", prompt: `Fix the merge conflict in ${project}` },
  {
    label: "Tidy old worktrees",
    prompt: `Ask before removing any. Check which old worktrees are safe to remove in ${project}`,
  },
];

const COACH: Asks = () => [
  { label: "Teach me something", prompt: "Teach me one short coding lesson." },
  {
    label: "Review how I work",
    prompt: "Look at how I work and suggest the one change that would help most.",
  },
  { label: "Make a new Mono", prompt: "Help me make a new Mono that " },
];

const KICKOFF: Asks = () => [
  { label: "Start a project", prompt: "I want to start a new project: " },
  { label: "Test an idea", prompt: "Question this idea hard before I build it: " },
  { label: "Find a name", prompt: "Help me find a name for " },
];

const SWEEP: Asks = () => [
  {
    label: "What’s using space?",
    prompt: "Show me what is using space on this Mac. Survey only.",
  },
  { label: "Quick cleanup", prompt: "Do a quick cleanup of this Mac." },
  {
    label: "Find unused apps",
    prompt: "Which apps have I not opened in six months? Don’t remove any.",
  },
];

const STARTER_ASKS = [
  { spec: FIXER_MONO, asks: FIXER },
  { spec: COACH_MONO, asks: COACH },
  { spec: KICKOFF_MONO, asks: KICKOFF },
  { spec: SWEEP_MONO, asks: SWEEP },
];

/** Earlier Monos the app no longer makes, known by the names it gave them. */
const NAMED_ASKS = new Map<string, Asks>([
  ["Logo Maker", () => [
    { label: "Design a logo", prompt: "Design a logo for " },
    { label: "Who needs a logo?", prompt: "Which of my projects still need a logo?" },
    { label: "Pick a color", prompt: "Suggest a color and mascot for " },
  ]],
  ["AI Usage", () => [
    {
      label: "What’s left?",
      prompt: "How much of each AI plan is left, and when does each one reset?",
    },
    { label: "This week’s usage", prompt: "Where did my AI usage go this week?" },
    { label: "Which model now?", prompt: "Which model should I use right now for " },
  ]],
]);

/** For a Mono the user made and gave no suggestions. */
function plainAsks(projects: readonly MonoProject[]): MonoAsk[] {
  if (!projects.length) {
    return [
      { label: "What can you do?", prompt: "What can you help me with?" },
      {
        label: "Suggest a habit",
        prompt: "Suggest one thing you could do for me on a schedule.",
      },
    ];
  }
  const where = projects.length === 1 ? projects[0].name : "my projects";
  return [
    { label: "What’s going on?", prompt: `What’s going on in ${where}?` },
    { label: "What needs me?", prompt: `What needs my attention in ${where}?` },
    {
      label: "What’s next?",
      prompt: `What should we work on next in ${where}, and why?`,
    },
  ];
}

/** What to offer: the Mono's own suggestions, else ones that fit its job. */
export function monoAsks(mono: Mono): MonoAsk[] {
  if (mono.asks?.length) {
    return mono.asks.map((text) => ({ label: text, prompt: text }));
  }
  const { name, projects } = monoLook(mono);
  const fitting =
    STARTER_ASKS.find(({ spec }) => starterMonoId(spec) === mono.id)?.asks ??
    NAMED_ASKS.get(name);
  return (
    fitting?.(projects.length === 1 ? projects[0].name : "") ??
    plainAsks(projects)
  );
}

/** How long after the user's last message a chat counts as set aside. */
const RESTED_MS = 30 * 60_000;

/** When suggestions may show again: not in the middle of a back and forth. */
export function monoRestsAt(blocks: readonly Block[]): number {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    // Turns the app starts itself are not the user talking.
    if (block.role !== "user" || block.internal || block.draft) continue;
    const { startedAt = 0, sentAt = 0, durationMs = 0 } = block;
    return Math.max(startedAt + durationMs, sentAt) + RESTED_MS;
  }
  return 0;
}
