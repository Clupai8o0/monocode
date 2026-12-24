import { useCallback, useEffect, useState } from "react";
import { loginHarness } from "../../../integrations/harness/core/auth";
import { HARNESS_TITLE, type HarnessId } from "../model/session";
import { Modal } from "../../../shared/ui/Modal";
import {
  ProviderSignInPanel,
  type ProviderSignInState,
} from "./ProviderSignInPanel";

type Props = {
  harness: HarnessId;
  accountId?: string;
  onSignedIn?: () => void;
  onRunningChange?: (running: boolean) => void;
  onClose: () => void;
};

export function ProviderSignInDialog({ harness, accountId, onSignedIn, onRunningChange, onClose }: Props) {
  const [state, setState] = useState<ProviderSignInState>("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setState("idle");
    setError(null);
  }, [harness, accountId]);

  const signIn = useCallback(() => {
    setState("running");
    setError(null);
    onRunningChange?.(true);
    void loginHarness(harness, accountId).then(
      () => {
        setState("complete");
        onSignedIn?.();
      },
      (reason: unknown) => {
        setState("error");
        setError(
          reason instanceof Error
            ? reason.message
            : `Could not sign in to ${HARNESS_TITLE[harness]}.`,
        );
      },
    ).finally(() => onRunningChange?.(false));
  }, [harness, accountId, onSignedIn, onRunningChange]);

  return (
    <Modal
      onClose={onClose}
      title="Authentication required"
      description={`Sign in to continue using ${HARNESS_TITLE[harness]}.`}
      size="sm"
      minimalHeader
    >
      <ProviderSignInPanel
        harness={harness}
        accountId={accountId}
        state={state}
        error={error}
        onSignIn={signIn}
        onComplete={onClose}
        completeActionLabel="Continue"
        autoFocus
      />
    </Modal>
  );
}
