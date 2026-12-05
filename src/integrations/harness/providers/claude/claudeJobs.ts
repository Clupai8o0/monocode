import type { AgentJob } from "../../../../features/sessions/model/session";
import {
  isAgentTaskType,
  isTerminalAgentTaskStatus,
  parseBackgroundTasks,
  parseTaskNotification,
  parseTaskStarted,
  parseTaskUpdated,
} from "./claudeProtocol";

/** Jobs outlive individual turns; the provider's full list always wins. */
export class ClaudeJobs {
  private running = new Map<string, AgentJob>();
  private known = new Map<string, { description: string; taskType: string }>();

  constructor(
    private changed: (jobs: AgentJob[]) => void,
    private ended: () => void,
  ) {}

  get size(): number {
    return this.running.size;
  }
  snapshot(): AgentJob[] {
    return [...this.running.values()].map((job) => ({ ...job }));
  }

  handle(frame: Record<string, unknown>): void {
    const previous = JSON.stringify(this.snapshot());
    const started = parseTaskStarted(frame);
    const updated = parseTaskUpdated(frame);
    const notice = parseTaskNotification(frame);
    const all = parseBackgroundTasks(frame);
    if (started && !started.ambient) {
      this.known.set(started.taskId, {
        description: started.description,
        taskType: started.taskType,
      });
      if (started.backgrounded) {
        this.put(started.taskId, started.description, started.taskType);
      }
    } else if (updated) {
      const known = this.known.get(updated.taskId);
      if (isTerminalAgentTaskStatus(updated.status)) {
        this.remove(updated.taskId);
        this.known.delete(updated.taskId);
      } else if (updated.backgrounded === false) {
        this.running.delete(updated.taskId);
      } else if (
        updated.backgrounded === true ||
        this.running.has(updated.taskId)
      ) {
        this.put(
          updated.taskId,
          updated.description ?? known?.description ?? "Background job",
          known?.taskType ?? "",
        );
      }
      if (known && updated.description) {
        known.description = updated.description;
      }
    } else if (notice && !notice.ambient) {
      this.remove(notice.taskId);
      this.known.delete(notice.taskId);
    } else if (all) {
      const ids = new Set(all.map((task) => task.taskId));
      for (const id of this.running.keys()) {
        if (!ids.has(id)) {
          this.remove(id);
        }
      }
      for (const task of all) {
        this.known.set(task.taskId, {
          description: task.description,
          taskType: task.taskType,
        });
        this.put(task.taskId, task.description, task.taskType);
      }
    }
    if (JSON.stringify(this.snapshot()) !== previous) {
      this.changed(this.snapshot());
    }
  }

  clear(): void {
    const changed = this.size > 0;
    this.running.clear();
    this.known.clear();
    if (changed) {
      this.changed([]);
    }
  }

  private put(id: string, description: string, taskType: string): void {
    this.running.set(id, {
      id,
      description,
      kind:
        taskType === "local_bash"
          ? "shell"
          : isAgentTaskType(taskType)
            ? "agent"
            : "other",
      startedAt: this.running.get(id)?.startedAt ?? Date.now(),
    });
  }

  private remove(id: string): void {
    if (this.running.delete(id)) {
      this.ended();
    }
  }
}
