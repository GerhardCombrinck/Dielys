import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { precachePaths, renderServiceWorker, SERVICE_WORKER_PATH } from "./src/sw/precache.js";

/**
 * Writes `dist/sw.js` once the build is on disk (ADR 0021): the template in
 * `src/sw/serviceWorker.js`, with the list of files to keep and a version made
 * from their contents. Hand-rolled because the whole job is these few lines,
 * which does not earn a plugin dependency (N1). `vite dev` never runs it, and
 * `main.tsx` registers no worker there.
 */
function serviceWorker(): Plugin {
  let outDir = "dist";
  return {
    name: "dielys-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    closeBundle() {
      const built = readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(outDir, join(entry.parentPath, entry.name)).split(sep).join("/"));
      const paths = precachePaths(built);
      const version = createHash("sha256");
      for (const path of paths) {
        const file = path === "/" ? "index.html" : path.slice(1);
        version.update(path).update(readFileSync(join(outDir, file)));
      }
      const template = readFileSync(join(import.meta.dirname, "src/sw/serviceWorker.js"), "utf8");
      writeFileSync(
        join(outDir, SERVICE_WORKER_PATH.slice(1)),
        renderServiceWorker(template, version.digest("hex").slice(0, 16), paths),
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  server: {
    port: 5173,
  },
});
