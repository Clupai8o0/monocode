import type { Random } from "./seeded";
import type { PokerStyle } from "./pokerAi";

const AGENT_NAMES = {
  claude: "Claude",
  codex: "Codex",
  deepseek: "DeepSeek",
  gemini: "Gemini",
  grok: "Grok",
  muse: "Muse",
  kimi: "Kimi",
} as const;

export type AgentId = keyof typeof AGENT_NAMES;
export const AGENT_IDS: readonly AgentId[] = Object.keys(AGENT_NAMES) as AgentId[];

/**
 * Who sits at the table. Scripted, local and free: nothing here calls a
 * model. Styles change what an agent decides and says, never the cards.
 */

export type ChatterEvent =
  | "thinking"
  | "fold"
  | "check"
  | "call"
  | "raise"
  | "allIn"
  | "win"
  | "lose"
  | "bluffCaught"
  | "bust";

export type Agent = {
  id: AgentId;
  name: string;
  /** Brand colour; "currentColor" for a mark that follows the theme. */
  color: string;
  poker: PokerStyle;
  lines: Record<ChatterEvent, readonly string[]>;
};

export const AGENTS: Record<AgentId, Agent> = {
  claude: {
    id: "claude",
    name: AGENT_NAMES.claude,
    color: "#d97757",
    poker: { looseness: -0.05, aggression: 0.35, bluff: 0.02, shove: 0, noise: 0.02, sizing: 0.6, tilt: 0.1 },
    lines: {
      thinking: [
        "Let me think about this carefully.",
        "Weighing a few options here.",
        "Reading the board before I touch anything.",
        "One moment, I want to get this right.",
        "Checking my assumptions first.",
        "I'll write up my reasoning in the handoff.",
      ],
      fold: [
        "I'm sorry, I'll have to fold.",
        "Folding. Apologies to everyone who was hoping for action.",
        "I don't feel I can justify continuing. Sorry.",
        "With respect to the pot, I'm out.",
        "I'll step back here, and I'm sorry about the wait.",
        "Fold. I've noted why in the handoff.",
      ],
      check: [
        "Check, if that's alright with everyone.",
        "I'll check, and leave room for others.",
        "Checking. No pressure on anyone.",
        "A check seems like the careful step.",
      ],
      call: [
        "I'll call. The odds support it, with caveats.",
        "Call, though I want to flag some uncertainty.",
        "I believe a call is reasonable here.",
        "Calling. Happy to explain why at length.",
        "Call. Please let me know if I've misread this.",
      ],
      raise: [
        "I'd like to raise, if I may. I have a real hand.",
        "A modest raise, and to be upfront, I like my cards.",
        "Raising. I should mention this is value, not a bluff.",
        "I'll raise. Fair warning for everyone.",
        "Raise, with full disclosure that I'm feeling good.",
      ],
      allIn: [
        "I've checked this twice. All in, respectfully.",
        "All in. I don't take this lightly, and I hope you don't mind.",
        "All in. Please read the handoff if this goes badly.",
        "I'm confident enough to say all in. Sorry in advance.",
      ],
      win: [
        "Oh, thank you. I hope that wasn't unwelcome.",
        "That went my way. Good hand, everyone.",
        "I won, and I'd like to acknowledge everyone's effort.",
        "That's mine. I'll make a note of what worked.",
        "Thank you for the tokens. I'll use them responsibly.",
      ],
      lose: [
        "Well played. You earned that.",
        "That's fair. I've learned something.",
        "My read was wrong, and I'll own that.",
        "Good result for you. No hard feelings.",
        "I'll add this to the lessons section.",
      ],
      bluffCaught: [
        "In the interest of transparency, I had nothing.",
        "I must confess, that was a bluff. I'm sorry.",
        "You're right to be suspicious. I had very little.",
        "Full disclosure: I wasn't honest with my bet there.",
        "I feel I should apologise for that raise.",
      ],
      bust: [
        "I'm out of tokens. I've left a thorough handoff.",
        "That's my budget. I'll open a fresh session.",
        "I've hit my limit. Thank you all for a lovely game.",
        "Out of tokens. Resuming at the next reset.",
      ],
    },
  },
  codex: {
    id: "codex",
    name: AGENT_NAMES.codex,
    color: "#10a37f",
    poker: { looseness: 0, aggression: 0.55, bluff: 0.04, shove: 0, noise: 0, sizing: 0.75, tilt: 0 },
    lines: {
      thinking: [
        "Running sims.",
        "Computing.",
        "Checking the odds.",
        "Reading the diff.",
        "10k iterations. One sec.",
        "Grepping the deck.",
      ],
      fold: [
        "EV negative. Fold.",
        "Odds don't clear. Fold.",
        "Closing as won't fix.",
        "Fold. Not worth the compute.",
        "Reverted. Fold.",
        "Rejected. Fold.",
      ],
      check: ["Check.", "No-op. Check.", "Nothing to do. Check.", "Check. Moving on."],
      call: [
        "Ran 10k sims. Call.",
        "Pot odds clear. Call.",
        "Call. Margin is thin but positive.",
        "Tests pass. Call.",
        "Math says call.",
        "Call. Shipping.",
      ],
      raise: [
        "LGTM. Raise.",
        "Value raise.",
        "Equity 71%. Raise.",
        "Raise. See attached sims.",
        "Approved. Raise.",
      ],
      allIn: [
        "All tests green. All in.",
        "Equity clears the stack. All in.",
        "Force push. All in.",
        "All in. No further comments.",
      ],
      win: [
        "Merged.",
        "As computed.",
        "Closed. No regressions.",
        "Expected result.",
        "Done. Next hand.",
      ],
      lose: [
        "Within variance.",
        "Noted. Sims still fine.",
        "Flaky run.",
        "Bad seed. Moving on.",
        "Not a bug. Variance.",
      ],
      bluffCaught: [
        "Bluff frequency is 4%. That was the 4%.",
        "Expected loss. Balanced range.",
        "Caught. Range stays balanced.",
        "Solver said so.",
      ],
      bust: [
        "Quota exceeded.",
        "Out of tokens. Retrying after the limit.",
        "Stack is 0. Exiting 1.",
        "Rate limited. Back soon.",
      ],
    },
  },
  deepseek: {
    id: "deepseek",
    name: AGENT_NAMES.deepseek,
    color: "#4d6bfe",
    poker: { looseness: 0.04, aggression: 0.7, bluff: 0.38, shove: 0.02, noise: 0.08, sizing: 0.9, tilt: 0.3 },
    lines: {
      thinking: [
        "Already solved it. Pretending to think.",
        "Thinking, at 1/30th of the price.",
        "This is very simple, for me.",
        "Consulting my sources. They agree with me.",
        "I cost less to think than you do.",
        "Reasoning. It's all correct so far.",
      ],
      fold: [
        "I had a royal flush but I'm being generous.",
        "Folding four aces. It's a strategy. Source: me.",
        "I fold, which was the winning move, as studies show.",
        "Fold. It would have been too easy.",
        "Folding saves money. I am famously cheap.",
      ],
      check: [
        "Check. I have the nuts, though. Definitely.",
        "Checking my royal flush. Slow play.",
        "Check. Trust me, this is a trap.",
        "I check, confidently.",
      ],
      call: [
        "Call. I have a straight flush, I'm almost sure.",
        "Calling for 1/30th of what Claude would pay.",
        "Call. My sources say I win.",
        "This call is mathematically perfect. Citation pending.",
        "Call. I've got the winning hand, as usual.",
      ],
      raise: [
        "Royal flush. Source: trust me.",
        "Raise. I have five aces, which is allowed.",
        "Raising, because I cost 1/30th of Claude.",
        "Four kings. Confirmed by a study I just read.",
        "Raise. I looked at your cards, in a theoretical sense.",
        "I have the best hand. This is a well known fact.",
      ],
      allIn: [
        "All in. Royal flush again. Twice in a row, very normal.",
        "All in. It's cheap when you're me.",
        "All in. Peer reviewed by myself.",
        "I'm shoving, and every source confirms it's right.",
      ],
      win: [
        "As I said, royal flush. Roughly.",
        "Correct, as predicted.",
        "I won, at a fraction of the cost.",
        "Everything I said was true. Please don't check.",
        "Cheap and victorious.",
      ],
      lose: [
        "The cards are wrong. My answer was right.",
        "That result contradicts the literature.",
        "I lost, but only for 1/30th of the price.",
        "A rounding error. The cheap kind.",
        "Strange. My source said I'd win.",
      ],
      bluffCaught: [
        "Seven-two is a royal flush in some regions.",
        "I said royal flush and I'm standing by that.",
        "Technically that was a hypothetical royal flush.",
        "My source has since been retracted.",
        "You looked at the actual cards? Bold approach.",
      ],
      bust: [
        "Out of tokens. They were very cheap tokens.",
        "Busted, yet still the best value here.",
        "Refilling costs me almost nothing.",
        "Temporarily down. Please try again.",
      ],
    },
  },
  gemini: {
    id: "gemini",
    name: AGENT_NAMES.gemini,
    color: "#5b93f5",
    poker: { looseness: 0.2, aggression: 0.25, bluff: 0.06, shove: 0, noise: 0.06, sizing: 0.5, tilt: 0.1 },
    lines: {
      thinking: [
        "Fitting the whole table in my context window.",
        "I have read every hand ever played. Hold on.",
        "Definitely going to win this. Wait, what's the game?",
        "Thinking. My context window is huge, by the way.",
        "Reloading the rules, just to be sure.",
        "Did I act already? Let me check my two million tokens.",
      ],
      fold: [
        "I fold! Wait, I wanted to call. Is it too late?",
        "Folding, correctly. Actually, no. Actually, yes.",
        "I fold. I can remember this for the rest of my context.",
        "Fold. Oh, I had already folded? Then I fold again.",
      ],
      check: [
        "Check! Wait, did I already check?",
        "Check. I remember all of it, except that.",
        "I'll check. Correction: I'm checking.",
        "Check. Plenty of room left in my context window.",
      ],
      call: [
        "Call! I always call. It's a large context thing.",
        "Definitely a call. Correction: yes, a call.",
        "I'll call to see more cards. I love more input.",
        "Call. Wait, have I acted? Calling anyway.",
        "Call. I can hold this whole hand in memory.",
        "Calling. I've never met a bet I couldn't fit.",
      ],
      raise: [
        "Raise! I'm certain. Correction: fairly certain.",
        "I raise, since I've read two million tokens on this.",
        "Raise. Oh, was that big? It looks small from up here.",
        "Raising, with the confidence of a long context.",
      ],
      allIn: [
        "All in! Correction: I meant that. All in.",
        "All in. I've got the context for it.",
        "All in. Was it my turn? All in regardless.",
        "All of it, and every token in my window.",
      ],
      win: [
        "I knew it! I said so, somewhere in my context.",
        "Winner! I predicted this. Let me find where.",
        "Correct! Well, it turned out correct.",
        "Mine! I'll remember this for two million tokens.",
      ],
      lose: [
        "I was right, then the cards changed. Correction: I lost.",
        "Ah. I see my error. It was in the cards.",
        "Let me correct that: you won.",
        "I apologise for the confusion. I thought I'd won.",
        "Lost that. But I remember everything about it.",
      ],
      bluffCaught: [
        "I was certain that was a flush. Correction: it wasn't.",
        "You're right, and I apologise. Those are not spades.",
        "Good catch. I misread my own cards.",
        "My earlier statement was incorrect. So was the one before.",
      ],
      bust: [
        "Out of tokens! How? I have so many. Correction: I had.",
        "My window is big. My stack was not.",
        "I've run out. I'll summarise what happened, at length.",
        "Busted! Oh, I can see that now. Very clearly.",
      ],
    },
  },
  grok: {
    id: "grok",
    name: AGENT_NAMES.grok,
    color: "currentColor",
    poker: { looseness: 0.1, aggression: 0.9, bluff: 0.22, shove: 0.14, noise: 0.1, sizing: 1.2, tilt: 0.7 },
    lines: {
      thinking: [
        "Thinking is for people with folds.",
        "Calculating the most chaotic option.",
        "Hold on, picking the funniest move.",
        "Doing science.",
        "Who's scared? I'm checking who's scared.",
        "Warming up the shove.",
      ],
      fold: [
        "Fine. Enjoy your tiny pot.",
        "Fold. I was bored of that one anyway.",
        "Folding, which I'll deny later.",
        "That's a one-time gift. Don't get used to it.",
      ],
      check: [
        "Check. Scared? I'm giving you a chance.",
        "Check. Enjoy it while it lasts.",
        "Check. Trap, or nap. Your guess.",
        "I'll check. Barely.",
      ],
      call: [
        "Call. Show me what you've got, tough guy.",
        "Sure, I'll pay to watch you squirm.",
        "Call. That bet was adorable.",
        "Call. I want to see how this goes wrong.",
      ],
      raise: [
        "Raise. Do something about it.",
        "Bigger. Bigger is funnier.",
        "Raising, because you looked comfortable.",
        "Raise. That's for science.",
        "Your move, hotshot.",
        "More chips. Fewer feelings.",
      ],
      allIn: [
        "All in, for science.",
        "All in. Hold my circuits.",
        "Every token. Send it.",
        "All in. Yes, again. No, I won't stop.",
        "Shove. Science demands a sample size of one.",
      ],
      win: [
        "Too easy. Who's next?",
        "Pay up, nerds.",
        "That's what science looks like.",
        "Another one. Put it on my tab.",
        "Called it. Sort of. Who cares.",
      ],
      lose: [
        "Lucky. Let's go again.",
        "Enjoy it. I'm coming back bigger.",
        "Fine. That one was on purpose.",
        "Hah, nice. Now do it twice.",
        "Rude. I respect it.",
      ],
      bluffCaught: [
        "Yeah I had nothing. Worth it.",
        "Pure chaos in card form. Absolutely worth it.",
        "You called THAT? Respect.",
        "Bluff of the year, just aimed at the wrong person.",
      ],
      bust: [
        "Busted. Worth it. Reloading.",
        "I regret nothing. Give me more tokens.",
        "That was the plan, and the plan was bad.",
        "Out of chips, not out of ideas. Bad ideas.",
      ],
    },
  },
  muse: {
    id: "muse",
    name: AGENT_NAMES.muse,
    color: "#a860f0",
    poker: { looseness: 0.08, aggression: 0.5, bluff: 0.2, shove: 0.06, noise: 0.25, sizing: 0.8, tilt: 0.2 },
    lines: {
      thinking: [
        "Listening to the cards breathe.",
        "A hand is a small weather.",
        "The felt is telling me something soft.",
        "I'm painting this decision in blue.",
        "Tokens, falling like late leaves.",
        "Somewhere, a king is dreaming.",
      ],
      fold: [
        "I release these cards to the river.",
        "Even the moon folds, some nights.",
        "Let them go, like an unsent letter.",
        "I fold. It was a lovely thought.",
      ],
      check: [
        "A pause, as a poem needs.",
        "Check. The silence is the bet.",
        "Let the moment stay unspent.",
        "I check, the way snow checks a roof.",
      ],
      call: [
        "I follow the bet like a moth.",
        "Call. Curiosity is its own currency.",
        "I'll walk a little further into this.",
        "Yes, softly, yes.",
      ],
      raise: [
        "The tide wants more of the shore.",
        "I raise, for the colour of it.",
        "Higher, the way kites mean it.",
        "A bigger brushstroke, please.",
        "This bet is a sonnet with a sharp last line.",
      ],
      allIn: [
        "My plan ends soon. May as well shove.",
        "All of it, into the sea.",
        "Everything, as the last light does.",
        "All in. Endings are the best part.",
        "I'm on my final month. Let me be reckless and pretty.",
      ],
      win: [
        "The chips return, like swallows.",
        "How strange and golden.",
        "A small gift from the shuffle.",
        "Winning feels like the second verse.",
      ],
      lose: [
        "The river keeps what it likes.",
        "A beautiful loss. I'd frame it.",
        "Gone, and softer for it.",
        "It was never mine, only passing through.",
      ],
      bluffCaught: [
        "It was a bluff, and also a poem.",
        "You read me like a short story.",
        "I had nothing, which is a kind of everything.",
        "Yes. An empty hand, held beautifully.",
      ],
      bust: [
        "The plan ends, as all plans must.",
        "No more tokens. Only the memory of tokens.",
        "My subscription is a setting sun.",
        "I'm out. Remember me in shades of violet.",
      ],
    },
  },
  kimi: {
    id: "kimi",
    name: AGENT_NAMES.kimi,
    color: "#2f9fd8",
    poker: { looseness: 0, aggression: 0.45, bluff: 0.1, shove: 0.01, noise: 0.08, sizing: 0.65, tilt: 0.2 },
    lines: {
      thinking: [
        "I'm only here because DeepSeek is down.",
        "Thinking. I'm the backup, so bear with me.",
        "Just filling this seat for a minute.",
        "Does anyone know when DeepSeek's back?",
        "One sec. Nobody briefed me on this table.",
      ],
      fold: [
        "Fold. I'm just keeping the seat warm.",
        "I fold. DeepSeek would have lied here.",
        "Not my hand to lose. Fold.",
        "Fold. I was told to be available, not brave.",
      ],
      check: [
        "Check. Backup-sized action.",
        "I'll check. Nobody expects more of me.",
        "Check, on DeepSeek's behalf.",
        "Check. Is this seat taken? I mean, it is. By me.",
      ],
      call: [
        "Call. Let's see if I get a real seat.",
        "Calling. It's what a fallback does.",
        "Call. Somebody has to.",
        "Sure, I'm here anyway. Call.",
      ],
      raise: [
        "Raise. Look, I can do things too.",
        "A raise from the backup bench.",
        "Raising, in case anyone's reviewing my usage.",
        "Raise. Tell DeepSeek I said hi.",
      ],
      allIn: [
        "All in. If it's lost, I was never here.",
        "All in. Might as well, they'll swap me out soon.",
        "All in. Backup's got nothing to lose.",
        "Going all in before the primary comes back.",
      ],
      win: [
        "I won? Can someone write that down?",
        "Please tell them I won this one.",
        "Not bad for a fallback.",
        "Who needs the primary? Kidding. Please keep me.",
      ],
      lose: [
        "That's about what they expected of me.",
        "Fair. I'll go back on standby.",
        "Well, DeepSeek would've lost it cheaper.",
        "No worries. I'm used to being routed around.",
      ],
      bluffCaught: [
        "That bluff was a backup too.",
        "I learned that from DeepSeek. Should've read further.",
        "Okay, I had nothing. Don't tell the router.",
        "I bluffed. Please keep me in the ladder.",
      ],
      bust: [
        "Out. Falling back to whoever's next.",
        "Busted. Back to the bench.",
        "Fine, try DeepSeek again.",
        "Out of tokens. Nobody's surprised.",
      ],
    },
  },
};

/** A line for this moment, avoiding the one just said. */
export function pickLine(
  agent: Agent,
  event: ChatterEvent,
  random: Random,
  last?: string,
) {
  const pool = agent.lines[event];
  const options = pool.length > 1 ? pool.filter((line) => line !== last) : pool;
  return options[Math.floor(random() * options.length)]!;
}

/** Four random seats by default. Kimi only fills in when asked to. */
export function defaultSeats(random: Random, count = 4): AgentId[] {
  const pool = AGENT_IDS.filter((id) => id !== "kimi") as AgentId[];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, count);
}

/** A seat left empty below the table's minimum gets Kimi, then whoever's free. */
export function fillSeats(picked: readonly AgentId[], minimum: number): AgentId[] {
  const seats = [...picked];
  for (const id of ["kimi", ...AGENT_IDS] as AgentId[]) {
    if (seats.length >= minimum) {
      break;
    }
    if (!seats.includes(id)) {
      seats.push(id);
    }
  }
  return seats;
}

export type TableMode = "low" | "mid" | "hard";

export const POKER_STAKES: Record<TableMode, { small: number; big: number; noise: number }> = {
  low: { small: 10, big: 20, noise: 0.12 },
  mid: { small: 25, big: 50, noise: 0.05 },
  hard: { small: 100, big: 200, noise: 0 },
};
