import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { ProjectRail } from "../../src/app/shell/ProjectRail";
import { useMovableControls } from "../../src/features/needsYou/ui/MovableControls";
import { NeedsYouButton } from "../../src/features/needsYou/ui/NeedsYouButton";
import {
  saveProjectRailWidth,
  saveSidebarDensity,
} from "../../src/features/settings/model/appearance";
import { TidyButton } from "../../src/features/tidy/ui/TidyButton";
import "../../src/styles/index.css";

// The real project rail and buttons at their widest, with only native IPC
// replaced, so the strip is measured the way the app lays it out.
const params = new URLSearchParams(location.search);
mockWindows("main");
mockIPC(
  (command) =>
    command === "plugin:window|is_fullscreen" ? params.has("fullscreen") : null,
  { shouldMockEvents: true },
);
saveProjectRailWidth(Number(params.get("width")));
saveSidebarDensity("compact");

function Fixture() {
  const needs = useMovableControls();
  return (
    <div className="flex h-screen bg-background-base text-content">
      {needs.mount(
        <>
          <NeedsYouButton count={12} doneCount={0} open={false} onClick={() => {}} />
          <TidyButton ready={120} onClick={() => {}} />
        </>,
      )}
      <ProjectRail
        cwd="/repo"
        recents={[{ path: "/repo", openedAt: 1 }]}
        onOpenProject={() => {}}
        onSelectProject={() => {}}
        onSearch={() => {}}
        onOpenInbox={() => {}}
        onTogglePanel={() => {}}
        canGoBack
        needsControls={needs.slot}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
