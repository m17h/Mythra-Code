import type { MythraClient } from "@mythra/client";
import { RouterProvider } from "@tanstack/react-router";
import { EngineContext } from "./data/hooks.ts";
import { router } from "./routes/router.tsx";

/** The engine connection, then the routes (routes/router.tsx); the frame is the root route. */
export function App({ client }: { client: MythraClient }) {
  return (
    <EngineContext value={client}>
      <RouterProvider router={router} />
    </EngineContext>
  );
}
