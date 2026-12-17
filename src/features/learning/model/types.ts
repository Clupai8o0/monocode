// Learn & Play: the shapes shared by the model, the art and the views.
//
// Course content never lives in this repo. A pack is a pack.json file in a
// folder the user picks (one sub-folder per course); the app only reads it.

/** The five card kinds. Each step carries at most one card of each kind. */
export type CardKind = "pattern" | "plan" | "trace" | "cost" | "watch";

export const CARD_KIND_LABELS: Record<CardKind, string> = {
  pattern: "Which pattern?",
  plan: "Plan it",
  trace: "Trace it",
  cost: "How fast?",
  watch: "Watch it",
};

export type PackCard = {
  /** Unique within the pack. Progress is keyed by `<pack slug>/<card id>`. */
  id: string;
  kind: CardKind;
  /** The question, shown before reveal. */
  prompt: string;
  /** An input and output, shown under the prompt in monospace. */
  example?: string;
  /** For "pattern" cards this is the pattern name, e.g. "Sliding window". */
  answer: string;
  /** One or two lines shown with the answer. */
  why?: string;
};

export type PackExercise = {
  title: string;
  /** Where the problem lives, e.g. a NeetCode or LeetCode page. */
  url?: string;
};

export type PackStep = {
  /** Unique within the pack. Progress is keyed by `<pack slug>/<step id>`. */
  id: string;
  title: string;
  /** About how long the step takes, video plus exercise. */
  minutes?: number;
  video?: { url: string; label?: string };
  /** A markdown note, relative to the pack's folder. */
  note?: string;
  cards: PackCard[];
  exercise?: PackExercise;
  /** XP for finishing the step. Given once. */
  xp: number;
};

/** A row on the path, e.g. "Sliding window", holding its steps in order. */
export type PackUnit = {
  id: string;
  title: string;
  steps: PackStep[];
};

export type Pack = {
  schema: 1;
  /** Folder-safe id, e.g. "js-algorithms". Must match ^[a-z0-9][a-z0-9-]{0,63}$. */
  slug: string;
  title: string;
  /** Optional tutor prompt for "Teach me". Placeholders: {pack} {unit} {step} {note} {exercise}. */
  tutor?: string;
  units: PackUnit[];
};

/** A pack as found on disk. */
export type LoadedPack = {
  pack: Pack;
  /** Absolute folder holding pack.json. Note paths resolve against it. */
  dir: string;
};

export type PackProblem = {
  /** The pack.json path that failed. */
  file: string;
  message: string;
};

export type PacksSnapshot = {
  folder: string;
  packs: LoadedPack[];
  problems: PackProblem[];
  /** "cached" = shown from the last read while a fresh read runs. */
  status: "empty" | "cached" | "loading" | "ready" | "error";
  error?: string;
  /** ms since epoch of the last finished disk read, 0 when never. */
  readAt: number;
};

// Progress is an append-only log of events. Each event has a unique id, so
// merging two logs (laptop + phone) never counts the same answer twice.

export type CardResult = "had" | "missed";

export type LearnEvent =
  | {
      id: string;
      /** ms since epoch. */
      at: number;
      type: "card";
      pack: string;
      card: string;
      result: CardResult;
    }
  | {
      id: string;
      at: number;
      type: "step-done";
      pack: string;
      step: string;
    }
  | {
      id: string;
      at: number;
      type: "rush";
      /** Pattern Rush round score. */
      score: number;
      correct: number;
      missed: number;
    };

/** Days until a card comes back: after a miss 1, then 3, then 7, then done. */
export const REVIEW_DAYS = [1, 3, 7] as const;

export type CardState = {
  /**
   * 0 after a miss (back in 1 day), 1 after one "had" (3 days), 2 after two
   * (7 days), 3 = learned, no more reviews.
   */
  stage: 0 | 1 | 2 | 3;
  /** ms since epoch when the card is due. Infinity once learned. */
  due: number;
  /** Times answered. */
  seen: number;
};

export type DerivedProgress = {
  /** Keys `<pack>/<step>`. */
  stepsDone: Set<string>;
  /** Keys `<pack>/<card>`. */
  cards: Map<string, CardState>;
  /** Distinct cards first answered today, counted against the daily limit. */
  newToday?: number;
  xp: number;
  /** Days in a row with any event, ending today or yesterday (local time). */
  streak: number;
  /** Best Pattern Rush score. */
  rushBest: number;
};

export type ReviewItem = {
  pack: string;
  card: PackCard;
  step: PackStep;
  unit: PackUnit;
  /** True when never answered before. */
  isNew: boolean;
};

export type PathUnitStatus = "done" | "now" | "next" | "locked";

export type PathUnit = {
  unit: PackUnit;
  status: PathUnitStatus;
  done: number;
  total: number;
};

export type TodayPlan = {
  /** Cards to review now, due first then new ones, capped. */
  review: ReviewItem[];
  /** The first unfinished step of the first pack with one, if any. */
  next?: { pack: LoadedPack; unit: PackUnit; step: PackStep };
};

// Settings. Stored apart from settings.ts under monocode.learn.* keys.

export type BuddyStyle = "smooth" | "pixel";
export type TalkLevel = "often" | "sometimes" | "quiet";
export type Hemisphere = "auto" | "south" | "north";

export type LearnSettings = {
  /** Folder with one sub-folder per course, each holding pack.json. "" = not set. */
  folder: string;
  companion: boolean;
  companionStyle: BuddyStyle;
  seasonal: boolean;
  talk: TalkLevel;
  /** The pixel study room behind the Learn page. */
  room: boolean;
  hemisphere: Hemisphere;
  /** New cards added to a day's review at most. */
  newPerDay: number;
  /** Slug of the pack shown first and used for "Today". "" = the first pack. */
  currentPack: string;
};

export const LEARN_SETTINGS_DEFAULT: LearnSettings = {
  folder: "",
  companion: true,
  companionStyle: "smooth",
  seasonal: true,
  talk: "sometimes",
  room: true,
  hemisphere: "auto",
  newPerDay: 10,
  currentPack: "",
};

// The companion.

export type Hat = "santa" | "shades" | "leaf" | "beanie" | "flower" | "pumpkin";
export type BuddyMood = "idle" | "happy" | "think" | "sad";

/** Asks the app to open a tutor chat. Handled in App.tsx. */
export type LearnChatRequest = {
  /** Folder the chat runs in: the pack's folder. */
  cwd: string;
  title: string;
  /** Put in the composer, not sent, so the user can edit it first. */
  prompt: string;
};
