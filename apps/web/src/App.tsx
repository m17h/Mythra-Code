import type { MythraClient } from "@mythra/client";
import { RouterProvider } from "@tanstack/react-router";
import { useEffect } from "react";
import { EngineContext } from "./data/hooks.ts";
import { answerPageChecks } from "./page-check/answer.ts";
import { router } from "./routes/router.tsx";
import { SignInHost } from "./signin/SignInDialog.tsx";

/** The engine connection, then the routes (routes/router.tsx); the frame is the root route. */
export function App({ client }: { client: MythraClient }) {
  useEffect(() => answerPageChecks(client), [client]);
  return (
    <EngineContext value={client}>
      <RouterProvider router={router} />
      <SignInHost />
    </EngineContext>
  );
}
