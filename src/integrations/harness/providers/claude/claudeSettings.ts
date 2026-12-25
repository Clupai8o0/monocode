import { nativeModelId } from "../../../../features/sessions/model/models";
import { sameProviderAccountId } from "../../../../features/providers/model/providerAccounts";
import { loadClaudeHooks } from "../../../../features/settings/model/settings";
import { dangerGuarded } from "../../core/dangerGuard";
import type { HarnessSessionInput } from "../../core/types";
import {
  isClaudeUltracodeEffort,
  normalizeClaudeCliEffort,
  resolveClaudeApiModelId,
  runtimeModeToPermission,
  type ClaudeCliSettings,
} from "./claudeProtocol";
import type { ClaudeControl } from "./claudeControl";

export function claudeSettings(input: HarnessSessionInput) {
  const native = nativeModelId(input.model);
  const effort = normalizeClaudeCliEffort(input.modelSettings?.effort, native);
  return {
    cwd: input.cwd,
    account: input.providerAccountId,
    guarded: guardedFullAccess(input),
    hooks: loadClaudeHooks(),
    model: resolveClaudeApiModelId(native, input.modelSettings?.context),
    effort,
    permissionMode:
      input.intent === "plan"
        ? ("plan" as const)
        : guardedFullAccess(input)
          ? // Every tool call comes back to the client, which allows all of
            // them but a shell command that cannot be undone.
            ("default" as const)
          : runtimeModeToPermission(input.runtimeMode),
    flags: {
      effortLevel: effort ?? null,
      ultracode: isClaudeUltracodeEffort(input.modelSettings?.effort),
      fastMode: input.modelSettings?.fast === "true",
      alwaysThinkingEnabled: input.modelSettings?.thinking === "true",
    } satisfies ClaudeCliSettings,
  };
}
export type ClaudeSettings = ReturnType<typeof claudeSettings>;

/** The Claude tools that take a command line. */
const GUARDED_ASK_TOOLS = ["Bash", "Monitor"];

/** Why a process restarts when only the guard's launch rules changed. */
export const GUARD_RESTART = "Permission check change";

/** Full access that still asks before a command that cannot be undone. */
export function guardedFullAccess(
  input: Pick<HarnessSessionInput, "runtimeMode" | "sessionId">,
): boolean {
  return input.runtimeMode === "full-access" && dangerGuarded(input.sessionId);
}

export function claudeRestartReason(
  current: ClaudeSettings,
  next: ClaudeSettings,
): string | undefined {
  if (current.cwd !== next.cwd) {
    return "Working directory change";
  }
  if (!sameProviderAccountId(current.account, next.account)) {
    return "Account change";
  }
  if (current.hooks !== next.hooks) {
    return "Hooks change";
  }
  // The launch settings carry the guard's ask rules, which only a new
  // process picks up.
  if (current.guarded !== next.guarded) {
    return GUARD_RESTART;
  }
  return undefined;
}

export async function updateClaudeSettings(
  current: ClaudeSettings,
  next: ClaudeSettings,
  control: ClaudeControl,
): Promise<void> {
  // Update each acknowledged field independently, so a failed later control can be retried.
  if (current.model !== next.model) {
    await control.request({ subtype: "set_model", model: next.model });
    current.model = next.model;
  }
  if (JSON.stringify(current.flags) !== JSON.stringify(next.flags)) {
    await control.request({
      subtype: "apply_flag_settings",
      settings: next.flags,
    });
    current.flags = next.flags;
    current.effort = next.effort;
  }
  if (current.permissionMode !== next.permissionMode) {
    await control.request({
      subtype: "set_permission_mode",
      mode: next.permissionMode,
    });
    current.permissionMode = next.permissionMode;
  }
}

export function launchOptions(
  input: HarnessSessionInput,
  resume: string | undefined,
  sessionId: string,
) {
  const settings = claudeSettings(input);
  return {
    model: settings.model,
    effort: settings.effort,
    permissionMode: settings.permissionMode,
    allowPermissionModeChanges: true,
    resume,
    sessionId: resume ? undefined : sessionId,
    settings: {
      ...settings.flags,
      ...(!settings.hooks ? { disableAllHooks: true } : {}),
      // The user's own allow rules would let a matching command run without
      // coming back to the client. An ask rule wins over them, so the guard
      // sees every command.
      ...(settings.guarded ? { permissions: { ask: GUARDED_ASK_TOOLS } } : {}),
    },
  };
}
