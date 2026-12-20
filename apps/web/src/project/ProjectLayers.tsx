import { useSearch } from "@tanstack/react-router";
import type { ProjectSearch } from "./nav.ts";
import { ProjectLayer } from "./ProjectLayer.tsx";
import { SetupLayer } from "./SetupLayer.tsx";

/** The project's layers, mounted once by the frame over the main area. The URL says which is open. */
export function ProjectLayers() {
  const s = useSearch({ strict: false }) as ProjectSearch;
  return (
    <>
      <ProjectLayer projectId={s.projectSettings} section={s.section} />
      <SetupLayer setup={s.setup} step={s.step} />
    </>
  );
}
