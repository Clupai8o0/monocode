import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { useState } from "react";
import { ProjectRail } from "../../src/app/shell/ProjectRail";
import { TitleBar } from "../../src/app/shell/TitleBar";
import { useMovableControls } from "../../src/features/needsYou/ui/MovableControls";
import { NeedsYouButton } from "../../src/features/needsYou/ui/NeedsYouButton";
import { NeedsYouControl } from "../../src/features/needsYou/ui/NeedsYouControl";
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

const noop = () => {};
const doneIds = new Set<string>();
const lookup = () => undefined;

// The inset title bar, whose arrows and bell follow the rail's width.
function InsetFixture() {
  const needs = useMovableControls();
  const [rail, setRail] = useState(0);
  const [ready, setReady] = useState(0);
  const style = { "--inset-rail-width": `${rail}px` } as React.CSSProperties;
  return (
    <div style={style} className="h-screen bg-background-base text-content">
      {needs.mount(
        <>
          <NeedsYouControl
            items={[]}
            count={0}
            doneIds={doneIds}
            lookup={lookup}
            onOpenSession={noop}
          />
          <TidyButton ready={ready} onClick={noop} />
        </>,
      )}
      <TitleBar
        tabs={[]}
        activeId=""
        cwd="/repo"
        inset
        needsControls={needs.slot}
        onToggleSidebar={noop}
        onSelect={noop}
        onClose={noop}
        onCloseMany={noop}
        onReorder={noop}
      />
      <button id="slide" onClick={() => setRail(rail ? 0 : 300)}>slide</button>
      <button id="grow" onClick={() => setReady(120)}>grow</button>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  params.has("inset") ? <InsetFixture /> : <Fixture />,
);
