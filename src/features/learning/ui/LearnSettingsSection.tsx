import { useState } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import type { LearnSettingsControls } from "../../settings/ui/SettingsView";
import { saveLearnSettings, useLearnSettings } from "../model/learnSettings";
import { Buddy } from "./buddy/Buddy";
import { resolveHemisphere, seasonalHat } from "./buddy/seasons";
import { useChooseCoursesFolder } from "./index";

const seasons = [
  ["santa", "Dec"], ["shades", "Summer"], ["leaf", "Autumn"],
  ["beanie", "Winter"], ["flower", "Spring"], ["pumpkin", "31 Oct"],
] as const;

export function LearnSettingsSection({ Group, Row, Toggle, Segmented }: LearnSettingsControls)
{
  const settings = useLearnSettings();
  const { choose, error } = useChooseCoursesFolder();
  const [draft, setDraft] = useState<string>();
  const hat = settings.seasonal
    ? seasonalHat(new Date(), resolveHemisphere(settings.hemisphere))
    : null;
  return (
    <>
      <Group
        title="Companion"
        description="A small friend that peeks in from the corner, cheers you on and tells you what's waiting."
      >
        <Row label="Show companion" description="Peeks up on Learn and Play tabs.">
          <Toggle label="Show companion" on={settings.companion}
            onChange={(companion) => saveLearnSettings({ companion })} />
        </Row>
        <Row label="Style" description="Smooth, like the clupai site. Or pixel, like your Monos.">
          {(["smooth", "pixel"] as const).map((look) => (
            <button
              type="button"
              key={look}
              aria-pressed={look === settings.companionStyle}
              onClick={() => saveLearnSettings({ companionStyle: look })}
              className="w-32 max-w-[47%] overflow-hidden rounded-xl border border-content/10 pb-1.5 text-xs hover:bg-selection-subtle aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
            >
              <span className="mb-2 flex h-[70px] items-end justify-center overflow-hidden">
                <Buddy look={look} mood="happy" size={60} hat={hat} />
              </span>
              {look === "smooth" ? "Smooth" : "Pixel"}
            </button>
          ))}
        </Row>
        <Row label={
          <>
            Seasonal looks
            <div className="mt-1 text-xs font-normal leading-relaxed text-content/45">
              Dresses up for the time of year.{hat === "santa" && " A holiday hat until 1 January."}
            </div>
            <div className="mt-4 flex flex-wrap gap-x-2 gap-y-3">
              {seasons.map(([look, label]) => (
                <div className="flex w-16 flex-col items-center gap-1 text-[11px] font-normal text-content/55" key={look}>
                  <Buddy look={settings.companionStyle} size={44} mood="happy" hat={look} />
                  {label}
                </div>
              ))}
            </div>
          </>
        }>
          <Toggle label="Seasonal looks" on={settings.seasonal}
            onChange={(seasonal) => saveLearnSettings({ seasonal })} />
        </Row>
        <Row label="Talks" description="How often it says something. Quiet still shows it, without words.">
          <Segmented
            label="Talks"
            value={settings.talk}
            options={[
              { value: "often", label: "Often" },
              { value: "sometimes", label: "Sometimes" },
              { value: "quiet", label: "Quiet" },
            ]}
            onChange={(talk) => saveLearnSettings({ talk })}
          />
        </Row>
      </Group>
      <Group title="Learn and Play">
        <Row label={
          <>
            Courses folder
            <div className="mt-1 text-xs font-normal break-all text-content/55">{settings.folder || "No folder selected"}</div>
            {error && <div role="alert" className="text-xs text-diff-del-fg">{error}</div>}
          </>
        }>
          <SecondaryButton onClick={choose}>Choose</SecondaryButton>
        </Row>
        <Row label="Room behind Learn" description="The pixel study room behind the Learn page.">
          <Toggle label="Room behind Learn" on={settings.room}
            onChange={(room) => saveLearnSettings({ room })} />
        </Row>
        <Row label="New cards a day" description="Add up to 50 new cards to your daily review.">
          <input
            aria-label="New cards a day"
            type="number"
            min={0}
            max={50}
            value={draft ?? settings.newPerDay}
            className="w-16 rounded-md border border-content/15 bg-transparent px-2 py-1 text-sm tabular-nums"
            onChange={(event) => {
              const { value, valueAsNumber } = event.currentTarget;
              setDraft(value);
              if (Number.isFinite(valueAsNumber)) {
                saveLearnSettings({ newPerDay: Math.max(0, Math.min(50, Math.floor(valueAsNumber))) });
              }
            }}
            onBlur={() => setDraft(undefined)}
          />
        </Row>
      </Group>
    </>
  );
}
