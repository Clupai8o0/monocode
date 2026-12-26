import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { requestAddToChat } from "../model/quoteDraft";
import { composerDraft } from "../model/draftCache";
import {
  blockPicks,
  pickKey,
  setTaskPick,
  subscribeTaskPicks,
  type TaskPicksMap,
} from "../model/taskPicks";

type TaskPicksContextValue = {
  blockId: string;
  sessionId?: string;
  streaming: boolean;
};

const TaskPicksContext = createContext<TaskPicksContextValue | null>(null);

/** A side conversation owns its draft locally, outside the session cache. */
export type TaskPickTarget =
  | string
  | ((label: string, key: string, ticked: boolean) => void);
export const TaskTarget = createContext<TaskPickTarget | undefined>(undefined);

/** Current top-level Markdown block index provided by AgentMarkdown's BlockComponent. */
export const MarkdownBlockIndex = createContext<number>(0);

const EMPTY_PICKS: TaskPicksMap = Object.freeze({});
const NOOP_SUBSCRIBE = () => () => undefined;

function findOwnTaskCheckbox(item: Element): HTMLInputElement | null {
  for (const child of Array.from(item.children)) {
    if (
      child instanceof HTMLInputElement &&
      child.classList.contains("task-pick")
    ) {
      return child;
    }
    if (child.tagName === "P") {
      for (const grandchild of Array.from(child.children)) {
        if (
          grandchild instanceof HTMLInputElement &&
          grandchild.classList.contains("task-pick")
        ) {
          return grandchild;
        }
      }
    }
  }
  return null;
}

export function TaskPicksReply({
  blockId,
  sessionId,
  streaming = false,
  children,
}: {
  blockId: string;
  sessionId?: string;
  streaming?: boolean;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ blockId, sessionId, streaming }),
    [blockId, sessionId, streaming],
  );

  const onClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (streaming || event.defaultPrevented) return;
      const selection = window.getSelection?.();
      if (selection && !selection.isCollapsed) return;
      const target =
        event.target instanceof Element
          ? event.target
          : event.target instanceof Node
            ? event.target.parentElement
            : null;
      if (!target) return;
      if (target.closest("a, button, input, pre, code")) return;
      const item = target.closest("li");
      if (!item) return;
      const checkbox = findOwnTaskCheckbox(item);
      if (checkbox && !checkbox.disabled) {
        checkbox.click();
      }
    },
    [streaming],
  );

  return (
    <TaskPicksContext.Provider value={value}>
      <div className="contents" onClick={onClick}>
        {children}
      </div>
    </TaskPicksContext.Provider>
  );
}

type MarkdownInputProps = ComponentProps<"input"> & {
  node?: unknown;
  "data-task-label"?: string;
  "data-task-occurrence"?: string | number;
  "data-task-pick"?: string;
};

export function MarkdownTaskInput({
  node: _node,
  checked,
  defaultChecked,
  disabled,
  readOnly,
  className,
  onChange,
  "data-task-label": taskLabel,
  "data-task-occurrence": taskOccurrence,
  "data-task-pick": taskPick,
  ...props
}: MarkdownInputProps) {
  const reply = useContext(TaskPicksContext);
  const target = useContext(TaskTarget) ?? reply?.sessionId;
  const markdownBlock = useContext(MarkdownBlockIndex);
  const picks = useSyncExternalStore(
    reply ? subscribeTaskPicks : NOOP_SUBSCRIBE,
    () => (reply ? blockPicks(reply.blockId) : EMPTY_PICKS),
    () => EMPTY_PICKS,
  );

  if (!reply || !taskLabel || props.type !== "checkbox") {
    return (
      <input
        {...props}
        checked={checked}
        defaultChecked={defaultChecked}
        disabled={disabled}
        readOnly={readOnly}
        className={className}
        onChange={onChange}
      />
    );
  }

  const occurrence = Number(taskOccurrence ?? 0) || 0;
  const key = pickKey(markdownBlock, occurrence, taskLabel);
  const stored = picks[key];
  const isChecked =
    stored !== undefined
      ? stored === "ticked"
      : Boolean(checked ?? defaultChecked);

  return (
    <input
      {...props}
      type="checkbox"
      data-task-label={taskLabel}
      data-task-occurrence={String(occurrence)}
      className={className ? `task-pick ${className}` : "task-pick"}
      aria-label={taskLabel}
      checked={isChecked}
      disabled={reply.streaming}
      onChange={(event) => {
        const ticked = event.currentTarget.checked;
        setTaskPick(reply.blockId, key, ticked);
        const owner = `${reply.blockId}:${key}`;
        const text = taskPick ?? taskLabel;
        if (typeof target === "function") {
          target(text, owner, ticked);
        } else if (target) {
          const mode = composerDraft(target).pick(text, owner, ticked);
          if (mode) requestAddToChat(text, mode, target);
        }
      }}
    />
  );
}
