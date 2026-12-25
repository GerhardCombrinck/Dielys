/**
 * What the service worker keeps on the device (ADR 0021), worked out from the
 * files a build produced. Pure, so the choice is tested here and
 * `vite.config.ts` only does the reading and writing around it.
 */

/** The built worker's address. Root, so its scope is the whole client. */
export const SERVICE_WORKER_PATH = "/sw.js";

/**
 * Left out of the kept files:
 * - the worker itself;
 * - what only the phone's own installer reads (the manifest and the icons),
 *   which is never asked for by a running page.
 */
const NOT_KEPT = [/^sw\.js$/, /^manifest\.webmanifest$/, /^apple-touch-icon\.png$/, /^icons\//];

/**
 * The paths to keep, given every file in the build output (relative to it,
 * forward slashes). `index.html` is kept as `/`, the one address the shell is
 * asked for by: the server answers `/index.html` with a redirect, and a
 * redirected answer cannot be used for a page load.
 */
export function precachePaths(builtFiles: readonly string[]): string[] {
  return builtFiles
    .filter((file) => !NOT_KEPT.some((pattern) => pattern.test(file)))
    .map((file) => (file === "index.html" ? "/" : `/${file}`))
    .sort();
}

/** Fills the template's two placeholders. Throws when either is missing, so a
 * renamed placeholder fails the build instead of shipping a worker that keeps
 * nothing. */
export function renderServiceWorker(
  template: string,
  version: string,
  paths: readonly string[],
): string {
  for (const placeholder of ['"__VERSION__"', "__PRECACHE__"]) {
    if (!template.includes(placeholder)) {
      throw new Error(`service worker template has no ${placeholder}`);
    }
  }
  return template
    .replace('"__VERSION__"', JSON.stringify(version))
    .replace("__PRECACHE__", JSON.stringify(paths));
}
