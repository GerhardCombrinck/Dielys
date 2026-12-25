import { describe, expect, it } from "vitest";
import { precachePaths, renderServiceWorker } from "./precache.js";
import template from "./serviceWorker.js?raw";

describe("precachePaths", () => {
  it("keeps the shell as / and the files it loads", () => {
    expect(
      precachePaths([
        "index.html",
        "assets/index-abc.js",
        "assets/index-def.css",
        "favicon.svg",
        "tick_chime.wav",
      ]),
    ).toEqual([
      "/",
      "/assets/index-abc.js",
      "/assets/index-def.css",
      "/favicon.svg",
      "/tick_chime.wav",
    ]);
  });

  it("leaves out the worker and what only an installer reads", () => {
    expect(
      precachePaths([
        "index.html",
        "sw.js",
        "manifest.webmanifest",
        "apple-touch-icon.png",
        "icons/icon-192.png",
        "icons/maskable-512.png",
      ]),
    ).toEqual(["/"]);
  });
});

describe("renderServiceWorker", () => {
  it("fills in the version and the list of the real template", () => {
    const script = renderServiceWorker(template, "v1", ["/", "/assets/a.js"]);
    expect(script).toContain('const VERSION = "v1";');
    expect(script).toContain('const PRECACHE = ["/","/assets/a.js"];');
    expect(script).not.toContain("__VERSION__");
    expect(script).not.toContain("__PRECACHE__");
  });

  it("refuses a template with a placeholder missing", () => {
    expect(() => renderServiceWorker("const PRECACHE = __PRECACHE__;", "v1", [])).toThrow();
    expect(() => renderServiceWorker('const VERSION = "__VERSION__";', "v1", [])).toThrow();
  });
});
