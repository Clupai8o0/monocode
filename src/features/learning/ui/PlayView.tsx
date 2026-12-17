import { usePacks } from "../model/packs";
import { useProgress } from "../model/progress";
import { LearnShell, type LearnViewProps } from "./LearnView";
import { RushGame } from "./RushGame";

export function PlayView(props: LearnViewProps)
{
  const snapshot = usePacks();
  const { rushBest } = useProgress(snapshot.packs);
  return (
    <LearnShell {...props} title="Play">
      <RushGame snapshot={snapshot} rushBest={rushBest} active={props.active} />
    </LearnShell>
  );
}
