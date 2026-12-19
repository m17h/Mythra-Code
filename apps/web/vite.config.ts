import { EngineJson, HealthResponse, TicketResponse } from "@mythra/protocol";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { readDevEngine } from "../../scripts/dev-engine.ts";

// Vite stands in for the desktop shell only during local development.
const origin = "http://localhost:5173";
async function devTicket() {
  const info = EngineJson.parse(await readDevEngine());
  const host = `127.0.0.1:${info.port}`;
  const options = { redirect: "error", signal: AbortSignal.timeout(4000) } as const;
  const health = await fetch(`http://${host}/health`, { ...options, headers: { origin } });
  const engine = HealthResponse.parse(await health.json());
  if (
    engine.state !== "ready" ||
    engine.pid !== info.pid ||
    engine.instanceId !== info.instanceId
  ) {
    throw new Error("Dev engine unavailable");
  }
  const response = await fetch(`http://${host}/auth/ticket`, {
    ...options,
    method: "POST",
    headers: { origin, authorization: `Bearer ${info.bootstrapSecret}` },
  });
  const { ticket } = TicketResponse.parse(await response.json());
  return { wsUrl: `ws://${host}/ws`, ticket };
}

export default defineConfig({
  server: { host: "localhost", port: 5173, strictPort: true },
  plugins: [
    react(),
    tailwind(),
    {
      name: "local-engine-ticket",
      configureServer(server) {
        server.middlewares.use("/__mythra/ticket", async (req, res) => {
          res.setHeader("Cache-Control", "no-store");
          const local = ["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(
            req.socket.remoteAddress ?? "",
          );
          if (
            !local ||
            req.method !== "POST" ||
            req.headers.host !== "localhost:5173" ||
            req.headers.origin !== origin
          ) {
            res.writeHead(403).end();
            return;
          }
          try {
            const ticket = await devTicket();
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(ticket));
          } catch {
            res.writeHead(503).end();
          }
        });
      },
    },
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
