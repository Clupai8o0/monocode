import { OverlayNav } from "../../../app/shell/TitleBar";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { Gamepad } from "../../../shared/ui/icons";
import { GamesArea } from "./GamesDock";

type Props = {
  tabbed?: boolean;
  active?: boolean;
  besideRail?: boolean;
  compactRail?: boolean;
  onClose: () => void;
  onToggleSidebar?: () => void;
};

/** The sidebar's Play page: the same games as the dock, full size. */
export function GamesView({ tabbed, active = true, besideRail, compactRail, onClose, onToggleSidebar }: Props)
{
  return (
    <div role="region" aria-label="Play" className="flex min-h-0 min-w-0 flex-1 flex-col text-content">
      {!tabbed && (
        <div data-app-view-header className="flex h-10 shrink-0 select-none items-center" data-tauri-drag-region="deep">
          {IS_MAC && compactRail && <div className="w-4 shrink-0" />}
          {IS_MAC && !besideRail && <div className="w-[78px] shrink-0" />}
          {!besideRail && <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />}
          <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
            <Gamepad className="size-3.5 shrink-0 text-content/45" />
            <span className="min-w-0 truncate">Play</span>
          </div>
          {!IS_MAC && <WindowControls />}
        </div>
      )}
      <div className="mx-auto flex min-h-0 w-full max-w-[720px] flex-1 flex-col pb-6">
        <GamesArea active={active} />
      </div>
    </div>
  );
}
