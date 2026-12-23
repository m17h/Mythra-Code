// Gets the first new thread ready while the setup is still open. The engine lists each provider's models
// as it finds it, and those lists are fresh right then: asked for now, they're here when the composer
// comes up, where asking then could start the agent's CLI again. Shows nothing and holds nothing up;
// what fails here is asked for again by the composer, which says so.
import type { EntityOf } from "@mythra/client";
import { findModel } from "@mythra/protocol";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { keepModel } from "../composer/lastShown.ts";
import { useNewBinding } from "../composer/NewBinding.tsx";

export function FirstThread({
  project,
  quiet,
}: {
  /** The project New thread opens on; null: none yet, or a chat. */
  project: EntityOf<"project"> | null;
  /** The welcome's scene is over, so loading code can't make it stutter. */
  quiet: boolean;
}) {
  // Reads everything the chips are made of, and keeps what a new thread starts with (lastShown.ts).
  const { models, provider, model } = useNewBinding(project);
  const found = provider && findModel(models.get(String(provider.id)), model);
  const name = found?.label;
  const logo = provider?.logo;
  const id = provider && String(provider.id);
  useEffect(() => {
    if (id && model && name) keepModel(id, model, { name, ...(logo ? { logo } : {}) });
  }, [id, model, name, logo]);

  // The page the first message opens.
  const router = useRouter();
  useEffect(() => {
    if (!quiet) return;
    const thread = router.routesByPath["/projects/$projectId/threads/$threadId"];
    // A failed load is tried again when the page opens.
    const load = () => void Promise.resolve(router.loadRouteChunk(thread)).catch(() => {});
    // Once the step has slid in.
    const later = window.setTimeout(load, 1_000);
    return () => window.clearTimeout(later);
  }, [quiet, router]);
  return null;
}
