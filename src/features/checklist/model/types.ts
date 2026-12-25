/** Slot 13 contract: steps an agent sets for the user, shown beside its chat. */
export type ChecklistItem = {
  text: string;
  done: boolean;
  /** Who does it ("you", "agent"), when the agent says. */
  who?: string;
  /** Who ticked it: "user" or "agent". */
  by?: string;
  /** Heading the agent files it under; steps sharing one show together. */
  group?: string;
  /**
   * Where the user dragged it to within its heading (0 is first). Steps keep
   * their place in `items`, so the numbers an agent uses never shift.
   */
  rank?: number;
};

export type Checklist = {
  title: string;
  items: ChecklistItem[];
};

/**
 * One checklist call's input: action set|add|check|uncheck|remove|move|group|clear,
 * plus title, items, numbers, number, to, group.
 */
export type ChecklistOp = Record<string, unknown>;
