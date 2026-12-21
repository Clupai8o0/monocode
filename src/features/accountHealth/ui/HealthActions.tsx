import { createContext, useContext, useState, type ReactNode } from "react";
import { supportsHarnessLogin } from "../../../integrations/harness/core/authSupport";
import { ProviderSignInDialog } from "../../sessions/ui/ProviderSignInDialog";
import type { HealthFix } from "../model/accountHealth";
import { muteIssue, recheckHealth, type HealthRow } from "../model/healthStore";

export type HealthSection = Extract<HealthFix, { type: "settings" }>["section"];
type Login = Extract<HealthFix, { type: "signIn" }>;

const SignIn = createContext<((login: Login) => void) | null>(null);

/** One dialog per window. The notice is above dialogs, so its buttons must
 * also be disabled for a login started on the Providers page. */
export function HealthSignInProvider({ children }: { children: ReactNode }) {
  const [login, setLogin] = useState<Login | null>(null);
  // Closing the dialog does not cancel a browser login.
  const [running, setRunning] = useState(false);
  return (
    <SignIn.Provider value={running || login ? null : setLogin}>
      {children}
      {login && (
        <ProviderSignInDialog
          harness={login.harness}
          accountId={login.accountId}
          onClose={() => setLogin(null)}
          onRunningChange={setRunning}
          onSignedIn={() => {
            const { harness, accountId } = login;
            void recheckHealth({ force: true, login: { harness, accountId } });
          }}
        />
      )}
    </SignIn.Provider>
  );
}

const button = "rounded-md px-2.5 py-1.5 text-[12px] focus-visible:ring-2 focus-visible:ring-accent active:bg-content/20 disabled:cursor-default disabled:opacity-50";

export function HealthActions({ issue, onOpenSettings, onLater }: {
  issue: HealthRow;
  onOpenSettings: (section: HealthSection) => void;
  onLater?: () => void;
}) {
  const signIn = useContext(SignIn);
  const { fix } = issue;
  const canSignIn = fix.type === "signIn" && supportsHarnessLogin(fix.harness);
  const secondary = (
    <button
      type="button"
      disabled={!signIn}
      className={`${button} text-content/60 hover:bg-content/10 hover:text-content`}
      onClick={onLater ?? (() => muteIssue(issue.id, !issue.muted))}
    >
      {onLater ? "Later" : issue.muted ? "Unmute" : "Mute"}
    </button>
  );

  return (
    <>
      {onLater && secondary}
      {fix.type !== "none" && (
        <button
          type="button"
          disabled={!signIn}
          className={`${button} bg-content/10 font-medium hover:bg-content/15`}
          onClick={() => {
            if (canSignIn) {
              signIn?.(fix);
            } else {
              onOpenSettings(fix.type === "settings" ? fix.section : "providers");
            }
          }}
        >
          {canSignIn ? "Sign in" : "Open Settings"}
        </button>
      )}
      {!onLater && secondary}
    </>
  );
}
