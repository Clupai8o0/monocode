import { report } from "../../../../platform/errors/report";
import { buildControlRequest, parseControlResponse } from "./claudeProtocol";

/** Correlated CLI controls; registration precedes the write, including sync replies. */
export class ClaudeControl {
  private pending = new Map<
    string,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(
    private nextId: () => string,
    private write: (frame: Record<string, unknown>) => Promise<void>,
  ) {}

  async request(
    request: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId();
    const response = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `Claude control ${String(request.subtype)} timed out after 5 s`,
          ),
        );
      }, 5000);
      this.pending.set(id, { resolve, reject, timer });
    });
    try {
      // Handle write failures through the same response promise so it always has a consumer.
      void Promise.resolve()
        .then(() => this.write(buildControlRequest(id, request)))
        .catch((error: unknown) => {
          this.reject(
            id,
            error instanceof Error ? error : new Error(String(error)),
          );
        });
      return await response;
    } catch (error) {
      report(error, "claude.control");
      throw error;
    }
  }

  receive(frame: Record<string, unknown>): void {
    const response = parseControlResponse(frame);
    if (!response) {
      return;
    }
    const pending = this.pending.get(response.requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(response.requestId);
    if (response.ok) {
      pending.resolve(response.payload ?? {});
    } else {
      pending.reject(new Error(`Claude control failed: ${response.error}`));
    }
  }

  close(): void {
    for (const id of this.pending.keys()) {
      this.reject(
        id,
        new Error("Claude process exited before its control response"),
      );
    }
  }

  private reject(id: string, error: Error): void {
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(id);
    pending.reject(error);
  }
}
