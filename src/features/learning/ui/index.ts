import { useMemo, useState } from "react";
import { pickFolders } from "../../../platform/tauri/fs";
import { saveLearnSettings, useLearnSettings } from "../model/learnSettings";
import { usePacks } from "../model/packs";
import { todayPlan } from "../model/plan";
import { useProgress } from "../model/progress";

export function useLearnPlan()
{
  const snapshot = usePacks();
  const { packs } = snapshot;
  const settings = useLearnSettings();
  const { currentPack, newPerDay } = settings;
  const progress = useProgress(packs);
  // Progress ticks every minute. Avoid rebuilding the queue on shell renders.
  const plan = useMemo(
    () => todayPlan(packs, progress, Date.now(), newPerDay, currentPack),
    [packs, progress, newPerDay, currentPack],
  );
  return { snapshot, settings, progress, plan };
}

export function useLearnDue()
{
  return useLearnPlan().plan.review.length;
}

export function useChooseCoursesFolder()
{
  const [error, setError] = useState("");
  async function choose()
  {
    setError("");
    try {
      const [folder] = await pickFolders("Choose courses folder");
      if (folder) {
        saveLearnSettings({ folder });
      }
    } catch (err) {
      setError(String(err));
    }
  }
  return { choose, error };
}

export function ignoreStudyShortcut(event: KeyboardEvent, compact = false)
{
  const target = event.target instanceof Element ? event.target : document.activeElement;
  // After a grade the answer button disappears, leaving focus on the body.
  if (compact && target && target !== document.body && !target.closest(".play-dock")) {
    return true;
  }
  return event.defaultPrevented || event.repeat || event.isComposing ||
    event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
    (event.key === " " && !!target?.closest("button")) ||
    !!target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]');
}
