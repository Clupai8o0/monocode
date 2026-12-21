import { AGENTS, type AgentId } from "./agents";
import { Avatar, Chips, Dealer, PixelCard } from "./kit";
import { resultLine, type PokerGame } from "./match";
import { potTotal, type PokerSeat, type PokerState } from "./poker";
import { handName } from "./pokerEval";
import { handScores } from "./pokerRecap";
import { formatTokens } from "./tokens";

type Props = {
  hand: PokerState;
  ids: AgentId[];
  game: PokerGame;
  line: { id: AgentId; text: string } | null;
  active: boolean;
};

function status({ hand, ids, game, active }: Props)
{
  if (game.result !== "playing") {
    return resultLine(game);
  }
  if (hand.result) {
    const { pots, net, shown } = hand.result;
    const main = pots[0];
    const winner = main.winners[0];
    const name = winner === 0 ? "You win" : `${AGENTS[ids[winner - 1]].name} wins`;
    const score = shown[winner];
    if (main.winners.length > 1) {
      return `Split pot · ${handName(score)}`;
    }
    if (score === undefined) {
      return `${name} ${formatTokens(net[winner])} · Everyone else folded`;
    }
    const prize = pots.length === 1 ? formatTokens(net[winner]) : "the main pot";
    return `${name} ${prize} · ${handName(score)}`;
  }
  if (!active) {
    return "Paused";
  }
  if (hand.toAct < 0) {
    return hand.street === "river" ? "Showdown" : "Dealing…";
  }
  return hand.toAct === 0 ? "Your turn" : `${AGENTS[ids[hand.toAct - 1]].name} is thinking…`;
}

function SeatStatus({ seat, score, net }: { seat: PokerSeat; score?: number; net?: number })
{
  if (seat.out) {
    return <span>Out</span>;
  }
  if (seat.folded) {
    return <span>Folded</span>;
  }
  if (net !== undefined) {
    return <span className={net > 0 ? "text-diff-add-fg" : ""}>
      {score !== undefined ? handName(score) : net > 0 ? "Winner" : "Even"}
    </span>;
  }
  if (seat.allIn) {
    return <span>All in</span>;
  }
  if (seat.bet) {
    return <Chips amount={seat.bet} />;
  }
  return seat.acted ? "Check" : null;
}

export function PokerTable(props: Props)
{
  const { hand, game, ids, line, active } = props;
  const { toAct, result, seats } = hand;
  const you = seats[0];
  const scores = result ? handScores(hand) : {};
  const net = result?.net[0];
  return (
    <div className="poker-table">
      <div className="flex justify-evenly">
        {ids.map((id, index) => {
          const seat = seats[index + 1];
          const acting = active && toAct === index + 1;
          const won = (result?.net[index + 1] ?? 0) > 0;
          const name = AGENTS[id].name;
          return (
            <div key={id} data-seat={id} aria-current={acting || undefined}
              className={`poker-opponent ${acting ? "bg-selection-strong" : ""} ${seat.out ? "opacity-50" : ""}`}>
              <div className="relative">
                <Avatar id={id} talking={active && (acting || line?.id === id)} />
                {hand.button === index + 1 && <span className="absolute top-0 left-full ml-0.5"><Dealer /></span>}
              </div>
              <span className="font-medium">{name}</span>
              <span className={won ? "text-diff-add-fg" : "text-content/70"} title={String(seat.stack)}>
                {won ? "↑ " : ""}{formatTokens(seat.stack)}
              </span>
              <div className="flex h-[42px] gap-0.5">
                {(!seat.folded || result) && seat.hole.map((card, i) => (
                  <PixelCard key={`${game.hands}-${i}-${!!result}`} card={result ? card : null} scale={2} />
                ))}
              </div>
              <div className="poker-seat-status">
                <SeatStatus seat={seat} score={scores[index + 1]} net={result?.net[index + 1]} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="poker-chatter flex h-8 items-center justify-center text-center text-content/70">
        {line && <span><b>{AGENTS[line.id].name}</b> “{line.text}”</span>}
      </div>
      <div className="poker-felt rounded-xl">
        <div className="flex w-full items-center justify-between gap-1 text-content/70">
          <span>Hand {game.hands}</span>
          <span className="flex items-center gap-1 font-medium text-content">Pot <Chips amount={potTotal(hand)} /></span>
          <span>Blinds {hand.smallBlind}/{hand.bigBlind}</span>
        </div>
        <div aria-label="Community cards" role="group" className="poker-board flex justify-center gap-1.5">
          {[0, 1, 2, 3, 4].map(i => (
            <PixelCard key={hand.board[i] ?? i} card={hand.board[i]} scale={3} />
          ))}
        </div>
        <div role="status" className="text-center font-medium">{status(props)}</div>
      </div>
      <div data-seat="you" className="flex items-center justify-center gap-4">
        <div className={`flex gap-1 ${you.folded && !result ? "opacity-50" : ""}`} role="group" aria-label="Your cards">
          {you.hole.map(card => <PixelCard key={`${game.hands}-${card}`} card={card} scale={3} />)}
        </div>
        <div className="flex min-w-32 flex-col items-start gap-0.5">
          <div className="flex gap-1.5 font-semibold">You {hand.button === 0 && <Dealer />}</div>
          <div className="flex items-center gap-2">
            <Chips amount={you.stack} />
            {net !== undefined && net !== 0 && (
              <span className={net > 0 ? "text-diff-add-fg" : "text-diff-del-fg"}>
                {net > 0 ? "+" : ""}{net.toLocaleString("en-US")}
              </span>
            )}
          </div>
          <span className="flex h-4 items-center gap-1 text-content/70">
            {!result && !you.folded && !you.allIn && you.bet > 0 && "Bet"}
            <SeatStatus seat={you} score={scores[0]} net={net} />
          </span>
        </div>
      </div>
    </div>
  );
}
