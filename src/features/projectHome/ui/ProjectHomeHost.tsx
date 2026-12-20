import { closeProjectHome, useOpenProjectHome } from "../model/homeOpen";
import type { OpenSuggestedMono } from "../../monos/suggest/useMonoSuggestion";
import type { Session } from "../../sessions/model/session";
import { ProjectHomeDialog } from "./ProjectHomeDialog";

/** Slot 13: shows project home for whichever project asked for it. */
export function ProjectHomeHost({
  onOpenModels,
  onOpenSession,
  onNewChat,
  onOpenMono,
  liveSessions,
}: {
  onOpenMono?: OpenSuggestedMono;
  liveSessions?: readonly Session[];
  onOpenModels?: (project: string) => void;
  onOpenSession: (sessionId: string) => void;
  onNewChat?: (project: string, prompt: string) => void;
}) {
  const project = useOpenProjectHome();
  if (!project) return null;
  const name = project.replace(/\/+$/, "").split("/").pop() || project;
  return (
    <ProjectHomeDialog
      key={project}
      project={project}
      name={name}
      onClose={closeProjectHome}
      onOpenMono={onOpenMono}
      liveSessions={liveSessions}
      onOpenSession={onOpenSession}
      onNewChat={
        onNewChat
          ? (prompt) => {
              closeProjectHome();
              onNewChat(project, prompt);
            }
          : undefined
      }
      onOpenModels={
        onOpenModels
          ? () => {
              closeProjectHome();
              onOpenModels(project);
            }
          : undefined
      }
    />
  );
}
