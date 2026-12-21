export type SmokeConfig = {
  script: unknown;
  outDir: string;
  launchedAtMs: number;
};

export type SmokeScript = {
  name: string;
  timeoutMs: number;
  seed?: { localStorage?: Record<string, string> };
  steps: SmokeStep[];
};

export type MeasureActionStep =
  | HealthCheckStep
  | { do: "click"; text?: string; selector?: string; nth?: number }
  | { do: "type"; text: string; selector?: string }
  | PasteStep
  | { do: "press"; key: string; selector?: string }
  /** Fakes macOS Low Power Mode turning on or off (smoke builds only). */
  | { do: "lowPower"; on: boolean }
  | { do: "windowHide" }
  | { do: "windowShow" }
  /** Writes or deletes a file from outside the app, like a terminal or agent. */
  | WriteFileStep;

/** Replace one fake login and run the same forced check as a successful login. */
export type HealthCheckStep = {
  do: "healthCheck";
  harness: "claude" | "codex";
  accountId: string;
  signedOut?: boolean;
  signInEndsAt?: "+2h";
};

/** Node runner writes `text` by temp file + rename (how agents save), or deletes it. */
export type WriteFileStep = {
  do: "write";
  path: string;
  text?: string;
  /** Write `text` this many times (big files without a big script). */
  repeat?: number;
  delete?: boolean;
  /** Time allowed for a host command routed through this step. */
  timeout?: number;
};

export type PasteStep = {
  do: "paste";
  text: string;
  repeat?: number;
  selector?: string;
};

/**
 * What a waiting step looks for: visible text (optionally only inside
 * elements matching `in`), a visible element matching `selector`, or a
 * `window.postMessage` payload containing `message`.
 */
export type ScreenTarget =
  | { text: string; in?: string; selector?: undefined; message?: undefined }
  | {
      selector: string;
      /** Also require the element's form value to contain this. */
      value?: string;
      text?: undefined;
      in?: undefined;
      message?: undefined;
    }
  | { message: string; text?: undefined; in?: undefined; selector?: undefined };

export type SmokeStep =
  | HealthCheckStep
  | ({ do: "waitFor"; timeout?: number } & ScreenTarget)
  | ({ do: "expect"; timeout?: number } & ScreenTarget)
  | ({ do: "expectNot"; timeout?: number } & ScreenTarget)
  | { do: "click"; text?: string; selector?: string; nth?: number }
  | { do: "type"; text: string; selector?: string }
  | PasteStep
  | { do: "press"; key: string; selector?: string }
  | { do: "lowPower"; on: boolean }
  | { do: "windowHide" }
  | { do: "windowShow" }
  /** Checks a file (or glob) on disk; the Node runner does the work. */
  | { do: "file"; path: string; equals?: string; missing?: boolean; timeout?: number }
  | WriteFileStep
  /** Runs git and checks its trimmed output; the Node runner does the work. */
  | {
      do: "git";
      args: string[];
      cwd?: string;
      expect?: string;
      expectNot?: string;
      timeout?: number;
    }
  | { do: "snapshot"; name: string }
  | { do: "wait"; ms: number }
  /** Scrolls the nearest scrolling ancestor of `selector` (or itself), as a reader would. */
  | { do: "scroll"; selector: string; to: "top" | "bottom" }
  | { do: "mark"; name: string }
  | { do: "rss"; name: string }
  /** Time from the action until the target shows, or with `gone` until it goes. */
  | ({
      do: "measure";
      name: string;
      action: MeasureActionStep;
      gone?: boolean;
      timeout?: number;
    } & ScreenTarget)
  | { do: "lag"; name: string; ms: number }
  /** Counts frames, timer fires and running animations over `ms` (idle work). */
  | { do: "activity"; name: string; ms: number }
  /** `save`: persist like a confirmed app quit first (quit-and-reopen tests). */
  | { do: "quit"; save?: boolean }
  /** Reloads the window, then carries on with the next step. */
  | { do: "reload" };

export type StepRecord = {
  i: number;
  // "start": the script failed before its first step (invalid, or the app never got ready).
  do: SmokeStep["do"] | "start";
  ok: boolean;
  ms: number;
  error?: string;
};

export type SmokeResult = {
  name: string;
  ok: boolean;
  launchedAtMs: number;
  marks: Record<string, number>;
  rss: Record<string, number>;
  timings: Record<string, number>;
  steps: StepRecord[];
  snapshots: string[];
};
