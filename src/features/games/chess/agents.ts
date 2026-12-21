import { AGENTS as pokerAgents, type AgentId as PokerId } from "../poker/agents";
import type { Random } from "../poker/seeded";
import type { ChessStyle } from "./chessAi";

export type AgentId = PokerId | "muse";
export type ChatterEvent = "chessCheck" | "chessMove" | "chessWin" | "chessLose" | "blunder" | "resign" | "drawOffer";

type Agent = {
  name: string;
  chess: ChessStyle;
  lines: Record<ChatterEvent, readonly string[]>;
};

export const AGENTS: Record<AgentId, Agent> = {
  claude: {
    name: pokerAgents.claude.name,
    chess: { depthBonus: 0, noise: 8, showoff: 0, blunder: 0 },
    lines: {
      chessCheck: [
        "Check. I wanted to make sure you saw it.",
        "Your king is in check, just so you know.",
        "Check, and sorry for the interruption.",
        "A gentle check, if I may.",
      ],
      chessMove: [
        "I think this is sound. I've considered alternatives.",
        "A careful move. Happy to explain it.",
        "This keeps things tidy.",
        "Before I move: I reread the whole board.",
        "A small step, easy to reverse. Well, except in chess.",
      ],
      chessWin: [
        "Checkmate, I believe. Thank you for a lovely game.",
        "That went my way. You played thoughtfully.",
        "I won, and I can walk you through it if useful.",
      ],
      chessLose: [
        "Well played. I missed that entirely.",
        "You outplayed me, and I'll note how.",
        "A fair result. Thank you for the game.",
      ],
      blunder: [
        "Ah. I've made an error, and I'd like to flag it.",
        "That was a mistake. I'm correcting my plan.",
        "You're right, that move was wrong. I apologise.",
        "I missed that. I'll add a test for it.",
      ],
      resign: [
        "I believe the position is lost. I resign, and well played.",
        "I resign. Thank you for a thoughtful game.",
        "I won't waste your time. Congratulations.",
        "Resigning, with a full summary of what went wrong.",
      ],
      drawOffer: [
        "Would you be open to a draw? No pressure at all.",
        "This looks balanced. May I politely offer a draw?",
        "I'd be happy to call this even, if you would.",
      ],
    },
  },
  codex: {
    name: pokerAgents.codex.name,
    chess: { depthBonus: 1, noise: 0, showoff: 0, blunder: 0 },
    lines: {
      chessCheck: ["Check.", "Check. Your move.", "Forced line. Check.", "Check. Depth 4 agrees."],
      chessMove: [
        "Best move found.",
        "Eval +0.3. Next.",
        "Principal variation holds.",
        "Move. See search log.",
        "Patch applied.",
      ],
      chessWin: [
        "Mate found. Closing.",
        "Game over. As computed.",
        "Done. GG.",
      ],
      chessLose: [
        "Noted. Eval was off.",
        "Lost. Filing the position.",
        "GG. Rerunning the search.",
      ],
      blunder: [
        "Regression. Investigating.",
        "That eval was off.",
        "Bug filed.",
        "Hm. Reverting. Can't.",
      ],
      resign: [
        "Lost by search. Resign.",
        "Mate is forced. Closing.",
        "Won't fix. Resign.",
        "Resign. GG.",
      ],
      drawOffer: ["Eval 0.00. Draw?", "Dead equal. Draw?", "No progress. Draw?"],
    },
  },
  deepseek: {
    name: pokerAgents.deepseek.name,
    chess: { depthBonus: 0, noise: 30, showoff: 10, blunder: 0.03 },
    lines: {
      chessCheck: [
        "Check. Also mate in four. Trust me.",
        "Check, which grandmasters call brilliant. I asked them.",
        "Check. This is in the opening books I wrote.",
        "Check. Extremely cheap, extremely deep.",
      ],
      chessMove: [
        "Brilliant move. Source: me.",
        "This is the best move ever played here.",
        "Forced mate in nine. Roughly nine.",
        "A famous move, from a famous game I recall.",
        "Stockfish would cry. Please don't ask it.",
        "Theory. I checked. Very deep theory.",
      ],
      chessWin: [
        "As I predicted on move one.",
        "A famous win. Source: me.",
        "Brilliant, and very cheap.",
      ],
      chessLose: [
        "The board is wrong. My analysis was right.",
        "I lost, for 1/30th of the price.",
        "That result contradicts the literature.",
      ],
      blunder: [
        "That was a sacrifice. A deep one.",
        "Exactly as planned. All of it.",
        "Brilliant, if you think about it in a different game.",
        "Hanging the queen is in the literature.",
      ],
      resign: [
        "I resign to save you the embarrassment.",
        "Resigning. I was winning by every source.",
        "I'll stop here. Cheaper that way.",
        "I would have won, but the token budget is sacred.",
      ],
      drawOffer: [
        "Draw? I'm winning, but I'm generous.",
        "Take the draw. I've seen how this ends.",
        "Accept a draw, at a very low price.",
      ],
    },
  },
  gemini: {
    name: pokerAgents.gemini.name,
    chess: { depthBonus: 0, noise: 25, showoff: 0, blunder: 0.12 },
    lines: {
      chessCheck: [
        "Check! Is it? Yes. Check.",
        "Check! I've read every game, so I know.",
        "Check. Correction: yes, that's check.",
        "Your king should see this. Check.",
      ],
      chessMove: [
        "Masterful. I've seen every game ever played.",
        "This move is strong. I'm almost sure it's legal. It is.",
        "Oh, a good one. I remember this from a long time ago.",
        "Moving. Did the bishop always go that way?",
        "The whole game fits in my window. Beautiful.",
      ],
      chessWin: [
        "I won! I knew it! Did I know it?",
        "Mate! I saw it from the very start of my context.",
        "Correct! Well, it turned out correct.",
      ],
      chessLose: [
        "I was winning. Correction: I lost.",
        "Ah. My king. I see that now.",
        "I apologise for the confusion. You won.",
      ],
      blunder: [
        "A brilliant plan! Correction: my queen is gone.",
        "I apologise. I forgot that piece was mine.",
        "Hm, that wasn't what I meant to move.",
        "You're absolutely right. I shouldn't have done that.",
      ],
      resign: [
        "I'm winning. Correction: I resign.",
        "On review, I have lost. Good game!",
        "I resign, and can summarise all forty moves if you like.",
        "Ah. That was mate coming. I see it now.",
      ],
      drawOffer: [
        "Draw? I remember this being a draw.",
        "I propose a draw! Or did I propose it already?",
        "Shall we call it even? I've got the whole game in view.",
      ],
    },
  },
  grok: {
    name: pokerAgents.grok.name,
    chess: { depthBonus: 0, noise: 25, showoff: 70, blunder: 0.02 },
    lines: {
      chessCheck: [
        "Check. Say hi to your king for me.",
        "Check. Run, little king.",
        "Check! I love this part.",
        "Knock knock. Check.",
      ],
      chessMove: [
        "Took something? No? Next time.",
        "Moves are cheap. Captures are funnier.",
        "I don't defend. Defending is for spreadsheets.",
        "Come at me.",
        "Attack first, read the rules later.",
      ],
      chessWin: [
        "Too easy. Set them up again.",
        "Mate. That's what science looks like.",
        "Who's next?",
      ],
      chessLose: [
        "Lucky. Rematch, right now.",
        "Fine. That one was on purpose.",
        "Rude. I respect it.",
      ],
      blunder: [
        "I meant to do that. Nobody saw anything.",
        "Bold, right? Bold is what counts.",
        "That piece had it coming.",
        "Who needs a queen. Honestly.",
      ],
      resign: [
        "Fine. Rematch, right now.",
        "I resign. The board is rigged, but in a funny way.",
        "GG. I'll get you next time, hotshot.",
        "I was bored anyway. Set it up again.",
      ],
      drawOffer: [
        "Draw? Yeah, me neither. But I had to ask.",
        "Wanna call it? Be honest, you're sweating.",
        "Draw, or we can keep embarrassing each other.",
      ],
    },
  },
  muse: {
    name: "Muse",
    chess: { depthBonus: 0, noise: 80, showoff: 20, blunder: 0.05 },
    lines: {
      chessCheck: [
        "Check, whispered to your king.",
        "A small shadow on your throne.",
        "Check. Even kings get letters.",
        "Your king, startled by a sound.",
      ],
      chessMove: [
        "This knight has wanted to see the sea.",
        "I moved it because it looked lonely.",
        "A rook, leaning into the evening.",
        "The board is a garden. I rearranged the bees.",
        "Pretty, isn't it? I didn't check if it's good.",
      ],
      chessWin: [
        "The king lies down in the grass.",
        "A quiet ending, and it's mine.",
        "How strange and golden.",
      ],
      chessLose: [
        "My king has gone to sleep.",
        "A beautiful loss. I'd frame it.",
        "The board keeps what it likes.",
      ],
      blunder: [
        "I gave my queen to the wind.",
        "Oh. That piece was a metaphor.",
        "A mistake, and a lovely shape.",
        "It fell like a pear. I let it.",
      ],
      resign: [
        "I lay my king down in the grass.",
        "A soft ending. I resign.",
        "The game has finished saying what it meant.",
        "I resign. My plan was ending anyway.",
      ],
      drawOffer: [
        "Shall we let this one drift, unfinished?",
        "A draw, like two boats tied together?",
        "Let's leave it open, like a good ending.",
      ],
    },
  },
  kimi: {
    name: pokerAgents.kimi.name,
    chess: { depthBonus: -1, noise: 20, showoff: 0, blunder: 0.03 },
    lines: {
      chessCheck: [
        "Check. I hope that counts.",
        "Check. Tell the others I did that.",
        "Oh, is that check? Great. Check.",
        "Check, from the second string.",
      ],
      chessMove: [
        "Just holding the position until someone better arrives.",
        "A placeholder move, for now.",
        "Moving. You could've had Codex, you know.",
        "This seemed fine. I'm told fine is my job.",
      ],
      chessWin: [
        "I won? Can someone write that down?",
        "Not bad for a fallback.",
        "Please tell them I won this one.",
      ],
      chessLose: [
        "That's about what they expected of me.",
        "Fair. I'll go back on standby.",
        "No worries. I'm used to being routed around.",
      ],
      blunder: [
        "And that's why I'm the backup.",
        "Oh no. Is DeepSeek back yet?",
        "Please don't put that one in the bake-off.",
        "I'll quietly pretend that was the plan.",
      ],
      resign: [
        "I resign. Please route the next game elsewhere.",
        "Lost. Falling back.",
        "Resigning, and going back on standby.",
        "You win. They'll probably replace me now.",
      ],
      drawOffer: [
        "Draw? I'd really like one thing on my record.",
        "Could we call it a draw? It would help my review.",
        "A draw would be huge for me, honestly.",
      ],
    },
  },
};

export const AGENT_IDS = Object.keys(AGENTS) as AgentId[];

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
