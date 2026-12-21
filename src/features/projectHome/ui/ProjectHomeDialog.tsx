import { Modal } from "../../../shared/ui/Modal";
import { MonoSuggestionChip } from "../../monos/suggest/MonoSuggestionChip";
import {
  useMonoSuggestion,
  type OpenSuggestedMono,
} from "../../monos/suggest/useMonoSuggestion";
import type { Session } from "../../sessions/model/session";
import { ProjectHomeSections } from "./ProjectHomeSections";

type Props = {
  project: string;
  name: string;
  onClose: () => void;
  onOpenSession: (sessionId: string) => void;
  onOpenModels?: () => void;
  onOpenMono?: OpenSuggestedMono;
  liveSessions?: readonly Session[];
  /** Opens a new chat in this project with the prompt in its composer. */
  onNewChat?: (prompt: string) => void;
};

export function ProjectHomeDialog({
  project,
  name,
  onClose,
  onOpenSession,
  onOpenModels,
  onOpenMono,
  liveSessions,
  onNewChat,
}: Props) {
  const { chip } = useMonoSuggestion({
    place: "home",
    project,
    liveSessions,
    onOpenMono:
      onOpenMono &&
      ((id, prompt) => {
        onClose();
        return onOpenMono(id, prompt);
      }),
  });

  return (
    <Modal title={name} description="Project home" size="lg" onClose={onClose}>
      <div data-project-home className="max-h-[70vh] overflow-y-auto p-4">
        <ProjectHomeSections
          project={project}
          variant="dialog"
          onAfterAction={onClose}
          header={chip ? <MonoSuggestionChip {...chip} /> : null}
          fallbackActions={{
            openSession: onOpenSession,
            newChat: onNewChat ? (_, prompt) => onNewChat(prompt) : undefined,
            lookupSession: (id) =>
              liveSessions?.find((session) => session.id === id),
          }}
        />
        {onOpenModels ? (
          <button
            type="button"
            onClick={onOpenModels}
            className="mt-5 rounded px-1.5 py-0.5 text-[11.5px] font-medium text-content/65 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            Models for this project…
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
