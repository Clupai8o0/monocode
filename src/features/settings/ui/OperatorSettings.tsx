import { useEffect, useRef, useState, type ReactNode } from "react";
import { pickFolders } from "../../../platform/tauri/fs";
import { pathKey, prettyCwd, projectName } from "../../../shared/lib/paths";
import { FolderPlus } from "../../../shared/ui/icons";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { useOperatorPolicy } from "../../agent-app/hooks/useOperatorPolicy";
import {
  withProjectRule,
  type OperatorPolicy,
  type OperatorProjectRule,
} from "../../agent-app/model/operatorPolicy";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a project's own rule sets, as short labels. Empty when it sets nothing. */
export function operatorRuleLabels(rule: OperatorProjectRule): string[] {
  const labels: string[] = [];
  if (rule.client === true) {
    labels.push("Client");
  } else if (rule.client === false) {
    labels.push("Not client");
  }
  if (rule.operator === false) {
    labels.push("Operator off");
  }
  if (rule.verifyCommand) {
    labels.push(`Verify: ${rule.verifyCommand}`);
  }
  return labels;
}

/** Settings → Operator: client folders and the projects with their own rule. */
export function OperatorSettings() {
  const { policy, error, save } = useOperatorPolicy();
  const [actionError, setActionError] = useState<string | null>(null);
  // The folder picker is async; read the policy as it is when it returns.
  const latest = useRef(policy);
  useEffect(() => {
    latest.current = policy;
  }, [policy]);

  const apply = (next: OperatorPolicy) => {
    setActionError(null);
    save(next).catch((failure: unknown) => {
      setActionError(`Could not save: ${errorText(failure)}`);
    });
  };

  const addFolders = async () => {
    let picked: string[];
    try {
      picked = await pickFolders("Add client folder");
    } catch (failure) {
      setActionError(`Could not open the folder picker: ${errorText(failure)}`);
      return;
    }
    const current = latest.current;
    if (!current) {
      return;
    }
    const seen = new Set(current.clientFolders.map(pathKey));
    const added: string[] = [];
    for (const folder of picked) {
      const key = pathKey(folder);
      if (!seen.has(key)) {
        seen.add(key);
        added.push(folder);
      }
    }
    if (added.length > 0) {
      apply({ ...current, clientFolders: [...current.clientFolders, ...added] });
    }
  };

  const ruled = policy
    ? Object.entries(policy.projects)
        .map(([path, rule]) => ({
          path,
          name: projectName(path),
          labels: operatorRuleLabels(rule),
        }))
        .filter((entry) => entry.labels.length > 0)
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const shownError = actionError ?? error;

  return (
    <>
      <p className="max-w-xl text-[13px] leading-relaxed text-content/60">
        Every session can list, read and message sessions in other projects.
        Client projects are walled off: their sessions see only their own
        project, and no other project sees them.
      </p>
      {shownError ? (
        <p role="alert" className="pt-4 text-[12px] text-red-400">
          {shownError}
        </p>
      ) : null}
      {policy ? (
        <>
          <Group
            title="Client folders"
            description="Projects inside these folders are client projects unless their own rule says otherwise."
            action={
              <SecondaryButton onClick={() => void addFolders()}>
                <FolderPlus className="size-3.5" strokeWidth={1.75} />
                Add folder…
              </SecondaryButton>
            }
          >
            {policy.clientFolders.length === 0 ? (
              <Empty>No client folders.</Empty>
            ) : (
              <ul aria-label="Client folders" className="py-1.5">
                {policy.clientFolders.map((folder) => (
                  <li
                    key={pathKey(folder)}
                    className="flex items-center gap-4 px-4 py-2"
                  >
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[12px] text-content/80"
                      title={folder}
                    >
                      {prettyCwd(folder)}
                    </span>
                    <SecondaryButton
                      aria-label={`Remove ${prettyCwd(folder)}`}
                      onClick={() =>
                        apply({
                          ...policy,
                          clientFolders: policy.clientFolders.filter(
                            (item) => pathKey(item) !== pathKey(folder),
                          ),
                        })
                      }
                    >
                      Remove
                    </SecondaryButton>
                  </li>
                ))}
              </ul>
            )}
          </Group>
          <Group title="Projects with their own rules">
            {ruled.length === 0 ? (
              <Empty>
                No project has its own rule. Use a project's menu to change one.
              </Empty>
            ) : (
              <ul aria-label="Projects with their own rules" className="py-1.5">
                {ruled.map((entry) => (
                  <li
                    key={entry.path}
                    className="flex items-center gap-4 px-4 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-medium text-content">
                          {entry.name}
                        </span>
                        {entry.labels.map((label) => (
                          <span
                            key={label}
                            title={label}
                            className="max-w-56 truncate rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] text-content/50"
                          >
                            {label}
                          </span>
                        ))}
                      </div>
                      <p
                        className="mt-0.5 truncate text-[12px] text-content/45"
                        title={entry.path}
                      >
                        {prettyCwd(entry.path)}
                      </p>
                    </div>
                    <SecondaryButton
                      aria-label={`Reset ${entry.name}`}
                      onClick={() =>
                        apply(
                          withProjectRule(policy, entry.path, {
                            client: undefined,
                            operator: undefined,
                            verifyCommand: undefined,
                          }),
                        )
                      }
                    >
                      Reset
                    </SecondaryButton>
                  </li>
                ))}
              </ul>
            )}
          </Group>
        </>
      ) : error ? null : (
        <p className="text-[12px] text-content/45">Loading…</p>
      )}
    </>
  );
}

/** Same card as the Settings page `Group`, which SettingsView keeps private. */
function Group({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="pt-8 first:pt-0">
      <div className="flex items-end gap-4 pb-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold text-content">{title}</h2>
          {description ? (
            <p className="mt-1 text-[12px] leading-relaxed text-content/45">
              {description}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0 pb-0.5">{action}</div> : null}
      </div>
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        {children}
      </div>
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-3.5 text-[12px] text-content/45">{children}</p>;
}
