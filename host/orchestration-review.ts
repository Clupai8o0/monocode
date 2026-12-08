import { randomUUID } from "node:crypto";
import type { TextPromptInput } from "../src/integrations/harness/core/registry";
import type { HostProvider } from "./providers";
import { nativeModelId } from "../src/features/sessions/model/models";

/** A disposable plan session for providers without a text-generation adapter. */
export async function runReviewText(provider: HostProvider, input: TextPromptInput): Promise<string> {
  input.signal?.throwIfAborted();
  if (provider.runTextPrompt) return provider.runTextPrompt({ ...input, model: input.model ? nativeModelId(input.model) : undefined });
  const id = `review-${randomUUID()}`;
  let text = "";
  let failure: string | undefined;
  const abort = new AbortController();
  const stop = (reason = new Error("Review timed out")) => {
    abort.abort(reason);
    void provider.stop(id).catch((error) => console.error("Could not stop review session:", error));
  };
  const cancel = () => stop(input.signal?.reason ?? new Error("Review cancelled"));
  const timer = setTimeout(() => stop(), input.timeoutMs ?? 10 * 60_000);
  input.signal?.addEventListener("abort", cancel, { once: true });
  let rejectStopped!: (reason: unknown) => void;
  const stopped = new Promise<never>((_resolve, reject) => { rejectStopped = reject; });
  const onStopped = () => rejectStopped(abort.signal.reason);
  abort.signal.addEventListener("abort", onStopped, { once: true });
  try {
    input.signal?.throwIfAborted();
    await Promise.race([stopped, provider.send({
      sessionId: id, cwd: input.cwd, model: input.model ?? "", modelSettings: input.modelSettings,
      providerAccountId: input.providerAccountId, runtimeMode: "supervised", intent: "plan", ephemeral: true,
      signal: abort.signal, text: input.prompt,
      onEvent: (event) => {
        if (abort.signal.aborted) return;
        if (event.type === "message.delta") text = (text + event.text).slice(0, 12_000);
        if (event.type === "session.error") failure = event.message;
        if (event.type === "approval.requested") provider.approve(id, event.requestId, "deny");
        if (event.type === "question.asked") {
          failure = "Reviewer requested user input";
          stop(new Error(failure));
        }
      },
      onTurnResult: (result) => {
        if (result.status !== "completed") failure = result.error ?? `Reviewer ${result.status}`;
      },
    })]);
    input.signal?.throwIfAborted();
    if (failure) throw new Error(failure);
    if (abort.signal.aborted) throw new Error("Review timed out");
    return text;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", cancel);
    abort.signal.removeEventListener("abort", onStopped);
    await provider.stop(id);
  }
}
