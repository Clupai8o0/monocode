import type { AccountHealthControls } from "../../settings/ui/SettingsView";
import { saveHealthSettings, useHealthIssues, useHealthSettings } from "../model/healthStore";
import { HealthActions, type HealthSection } from "./HealthActions";

const intervalOptions = [
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "60", label: "1 h" },
  { value: "180", label: "3 h" },
];
const warningOptions = [
  { value: "24", label: "1 day" },
  { value: "72", label: "3 days" },
  { value: "168", label: "7 days" },
];

export function AccountHealthSettings({ Group, Row, Toggle, Select, onOpenSettings }:
  AccountHealthControls & { onOpenSettings: (section: HealthSection) => void }) {
  const settings = useHealthSettings();
  const issues = useHealthIssues();
  const remind = "Remind me until it's fixed";
  const warning = "Warn before a sign-in ends";
  return (
    <Group id="account-reminders" title="Account reminders">
      <div className="[&>.settings-row]:border-0 [&>.settings-row]:py-3">
        <Row label={remind}>
          <Toggle label={remind} on={settings.remind} onChange={(on) => saveHealthSettings({ remind: on })} />
        </Row>
        <Row label="Every">
          <Select
            label="Every"
            value={String(settings.everyMinutes)}
            options={intervalOptions}
            onChange={(value) => saveHealthSettings({ everyMinutes: Number(value) })}
          />
        </Row>
        <Row label={warning}>
          <Select
            label={warning}
            value={String(settings.warnHours)}
            options={warningOptions}
            onChange={(value) => saveHealthSettings({ warnHours: Number(value) })}
          />
        </Row>
        {issues.length === 0 && (
          <p className="px-4 py-3 text-[12px] text-content/60">Every account is signed in and set up.</p>
        )}
        {issues.map((issue) => (
          <Row
            key={issue.id}
            label={
              <div className={`break-words ${issue.muted ? "text-content/50" : ""}`}>
                <p data-health-issue={issue.id}>{issue.title}</p>
                <p className={`mt-1 text-[12px] font-normal leading-relaxed ${issue.muted ? "" : "text-content/60"}`}>
                  {issue.detail}
                </p>
              </div>
            }
          >
            <HealthActions issue={issue} onOpenSettings={onOpenSettings} />
          </Row>
        ))}
      </div>
    </Group>
  );
}
