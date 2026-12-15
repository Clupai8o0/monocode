/** Slot 13 contract: steps an agent sets for the user, shown beside its chat. */
export type ChecklistItem = {
  text: string;
  done: boolean;
  /** Who does it ("you", "agent"), when the agent says. */
  who?: string;
  /** Who ticked it: "user" or "agent". */
  by?: string;
};

export type Checklist = {
  title: string;
  items: ChecklistItem[];
};

/** One checklist call's input: action set|add|check|uncheck|remove|clear, plus title, items, numbers, number. */
export type ChecklistOp = Record<string, unknown>;
