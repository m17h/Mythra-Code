// The staging kit's update feed: latest.json and the installers it names, as GitHub serves them for a
// real release, but on this machine's loopback only.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { artifactsDir, FEED_PORT } from "./kit.mjs";

/** Serves whatever manifest was last passed to `offer`. `requests` is what the apps asked for. */
export async function startFeed() {
  let manifest = null;
  const requests = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://feed").pathname);
    requests.push(path);
    if (path === "/latest.json" && manifest) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(manifest));
    }
    const file = join(artifactsDir, basename(path));
    if (!/^\/[\w.-]+\.(exe|tar\.gz)$/.test(path) || !existsSync(file))
      return res.writeHead(404).end();
    res.writeHead(200, { "content-length": statSync(file).size });
    createReadStream(file).pipe(res);
  });
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen({ host: "127.0.0.1", port: FEED_PORT, exclusive: true }, done);
  });
  return {
    requests,
    offer(next) {
      manifest = next;
    },
    close() {
      server.closeAllConnections();
      return new Promise((done) => server.close(done));
    },
  };
}
