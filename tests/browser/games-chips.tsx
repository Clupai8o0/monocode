import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { GamesArea, GamesDock } from "../../src/features/games/ui/GamesDock";
import "../../src/styles/index.css";

// The real dock at its own width, and the Play page's column beside it, so the
// chips are measured the way the app lays them out.
function Fixture()
{
  return (
    <div className="h-screen bg-background-base text-content">
      <div data-play-page className="flex h-full w-[720px] max-w-[calc(100%-360px)] flex-col pb-6">
        <GamesArea active={false} />
      </div>
      <GamesDock busy={false} onClose={() => {}} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
