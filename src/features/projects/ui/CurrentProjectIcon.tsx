import { useTabGroupLogos } from "../hooks/useTabGroupLogos";
import { useProjectAppearance } from "../hooks/useProjectAppearance";
import { basename } from "../../../platform/tauri/fs";
import { projectKey, projectName } from "../../../shared/lib/paths";
import {
  resolveTabGroupColor,
  resolveTabGroupLabel,
  resolveTabGroupLogo,
  resolveTabGroupMascot,
} from "../../workspace/model/tabGroups";
import { ProjectLogoIcon } from "./ProjectLogoIcon";
import { ProjectMascot } from "./ProjectMascot";

/** The project's name as the rail and pickers show it, renames included. */
export function useProjectLabel(cwd: string): string {
  const { groupLabels } = useProjectAppearance();
  return resolveTabGroupLabel(
    projectKey(cwd),
    groupLabels,
    basename(cwd) || projectName(cwd),
  );
}

/** The project's saved logo, or its mascot when it has none. */
export function CurrentProjectIcon(props: ProjectIconProps) {
  return (
    <ProjectIcon
      {...props}
      appearance={useProjectAppearance()}
      logos={useTabGroupLogos()}
    />
  );
}

type ProjectIconProps = {
  cwd: string;
  busy?: boolean;
  className?: string;
  mascotClassName?: string;
};

/** The same icon for long lists, which load the saved looks once and share them. */
export function ProjectIcon({
  cwd,
  busy = false,
  className = "size-5",
  mascotClassName = "size-3.5",
  appearance: { groupColors, groupCustomColors, groupMascots },
  logos: groupLogos,
}: ProjectIconProps & {
  appearance: ReturnType<typeof useProjectAppearance>;
  logos: Record<string, string>;
}) {
  const key = projectKey(cwd);
  const seed = projectName(cwd);
  const logoPath = resolveTabGroupLogo(key, groupLogos);
  if (logoPath)
    return (
      <ProjectLogoIcon
        path={logoPath}
        className={`${className} shrink-0 rounded-[5px]`}
        imageClassName={className}
      />
    );
  return (
    <span
      className={`${className} grid shrink-0 place-items-center rounded-[5px] bg-content/8`}
    >
      <ProjectMascot
        project={seed}
        color={resolveTabGroupColor(key, groupColors, groupCustomColors, seed)}
        name={resolveTabGroupMascot(key, groupMascots)}
        className={mascotClassName}
        active={busy}
      />
    </span>
  );
}
