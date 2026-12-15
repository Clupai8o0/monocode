import { closeProjectHome, useOpenProjectHome } from "../model/homeOpen";
import { ProjectHomeDialog } from "./ProjectHomeDialog";

/** Slot 13: shows project home for whichever project asked for it. */
export function ProjectHomeHost({
  onOpenModels,
}: {
  onOpenModels?: (project: string) => void;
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
