import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { webOriginFor } from "../src/index.js";

/**
 * The static pages in `public/` (server/public-static/, served by Workers
 * static assets ahead of the Worker — server/wrangler.jsonc). Google Play
 * links to the privacy policy and the account deletion page, so a deploy
 * that stopped serving either would break the store listing without any
 * other test noticing. Both are plain HTML with their own inline script,
 * deliberately not part of the `web/` SPA (ADR 0007) — Play's crawler is not
 * guaranteed to run client-side JS.
 */
describe("static pages", () => {
  for (const [path, heading] of [
    ["/privacy", "Privacy policy"],
    ["/account/delete", "Delete your Die Lys account"],
    ["/account/delete/confirm", "Delete your account for good?"],
  ] as const) {
    it(`serves ${path}`, async () => {
      // Through the binding: SELF calls the Worker's own fetch directly and
      // skips the asset router that sits in front of it once deployed.
      const response = await env.ASSETS.fetch(`https://dielys.test${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(await response.text()).toContain(heading);
    });
  }

  it("leaves the Worker's own routes to the Worker", async () => {
    const health = await SELF.fetch("https://dielys.test/health");
    expect(await health.json()).toMatchObject({ ok: true });

    const assetLinks = await SELF.fetch("https://dielys.test/.well-known/assetlinks.json");
    expect(assetLinks.headers.get("content-type")).toContain("application/json");
  });
});

/**
 * `web/`'s built SPA shell (`web/dist/index.html`, copied into
 * `public/` by scripts/build-web-public.sh) — served at `/` itself and at
 * every browser route the Worker does not otherwise recognise, so
 * `web/src/router.tsx` can take over client-side. Through SELF, not the
 * ASSETS binding directly, because the routing that decides this (the GET
 * fallback in src/index.ts) is the Worker's own job, not the asset router's.
 */
describe("web client shell", () => {
  for (const path of ["/", "/magic", "/invite", "/settings", `/lists/${crypto.randomUUID()}`]) {
    it(`serves the SPA shell for GET ${path}`, async () => {
      const response = await SELF.fetch(`https://dielys.test${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      const body = await response.text();
      expect(body).toContain("<title>Die Lys</title>");
      expect(body).toContain('<div id="root">');
    });
  }

  it("still 404s an unrecognised non-GET request", async () => {
    const response = await SELF.fetch("https://dielys.test/this-is-not-a-route", {
      method: "POST",
    });
    expect(response.status).toBe(404);
  });
});

/**
 * ADR 0021: the web client can be put on a phone's home screen and start with
 * no signal. Everything that needs is a file in `public/`, written by `web/`'s
 * build and copied by scripts/build-web-public.sh; a build that stopped
 * producing one of them would leave an installed copy without an icon, or
 * unable to open offline, and nothing else here would notice.
 */
describe("the web client installs to a home screen (ADR 0021)", () => {
  const ORIGIN = "https://dielys.test";

  it("links its manifest and touch icon from the shell", async () => {
    const shell = await (await SELF.fetch(`${ORIGIN}/`)).text();
    expect(shell).toContain('<link rel="manifest" href="/manifest.webmanifest"');
    expect(shell).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png"');

    const icon = await env.ASSETS.fetch(`${ORIGIN}/apple-touch-icon.png`);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
  });

  it("serves a manifest that opens full screen, and every icon it names", async () => {
    const response = await env.ASSETS.fetch(`${ORIGIN}/manifest.webmanifest`);
    expect(response.status).toBe(200);
    const manifest = (await response.json()) as {
      display: string;
      start_url: string;
      icons: { src: string }[];
    };
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/");
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      const asset = await env.ASSETS.fetch(`${ORIGIN}${icon.src}`);
      expect(asset.status, icon.src).toBe(200);
    }
  });

  it("serves a worker whose every kept file exists", async () => {
    const response = await env.ASSETS.fetch(`${ORIGIN}/sw.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("javascript");
    const script = await response.text();
    // Filled in by the build; a template shipped as it stands keeps nothing.
    expect(script).not.toContain("__PRECACHE__");
    const kept = JSON.parse(/const PRECACHE = (\[[^\]]*\]);/.exec(script)?.[1] ?? "[]") as string[];
    // The shell, by the one address it is asked for, and the script it loads.
    expect(kept).toContain("/");
    expect(kept.some((path) => /^\/assets\/.+\.js$/.test(path))).toBe(true);
    for (const path of kept) {
      // `/` is the Worker's to answer (run_worker_first), as a browser gets it.
      const asset =
        path === "/" ? await SELF.fetch(`${ORIGIN}/`) : await env.ASSETS.fetch(`${ORIGIN}${path}`);
      expect(asset.status, path).toBe(200);
      expect(asset.redirected, path).toBe(false);
    }
  });
});

/**
 * ADR 0018: one Worker, two hosts. `dielys.com` (`APP_BASE_URL`) is the public
 * site — the home page at `/`, and every page that belongs to the web client
 * redirected to it; `app.dielys.com` (`WEB_BASE_URL`) is the web client. The
 * hosts come from wrangler.jsonc's top-level `vars`, which is what these tests
 * run with. Through SELF for the same reason as above: telling the hosts apart
 * is the Worker's job. What SELF cannot show is that `/` reaches the Worker at
 * all once deployed (`run_worker_first` in wrangler.jsonc) — the asset router
 * that decides that is not in front of SELF.
 */
describe("the public site and the web client share a Worker (ADR 0018)", () => {
  const SITE = "https://dielys.com";
  const WEB = "https://app.dielys.com";

  it("serves the home page at the public site's root", async () => {
    const response = await SELF.fetch(`${SITE}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const body = await response.text();
    expect(body).toContain("The shared list that updates as you shop.");
    expect(body).not.toContain('<div id="root">');
    // Both ways in: the store, and the web client on its own host.
    expect(body).toContain('href="https://play.google.com/store/apps/details?id=za.co.dielys"');
    expect(body).toContain(`href="${WEB}"`);
  });

  it("serves everything the home page loads", async () => {
    const home = await (await env.ASSETS.fetch(`${SITE}/home`)).text();
    const local = [...home.matchAll(/(?:src|href)="(\/[^"#]*)"/g)].map(
      (match) => match[1] as string,
    );
    expect(local).toContain("/home.css");
    expect(local.filter((path) => path.startsWith("/img/")).length).toBeGreaterThan(0);
    for (const path of new Set(local)) {
      if (path === "/") continue; // the Worker's, covered above
      const asset = await env.ASSETS.fetch(`${SITE}${path}`);
      expect(asset.status, path).toBe(200);
    }
  });

  it("serves the web client at its own host's root", async () => {
    const response = await SELF.fetch(`${WEB}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<div id="root">');
  });

  for (const path of [
    "/magic?token=abc_DEF-123",
    "/invite?token=xyz",
    "/settings",
    "/admin",
    `/lists/${crypto.randomUUID()}`,
  ]) {
    it(`sends ${path.split("?")[0]} on the public site to the web client`, async () => {
      const response = await SELF.fetch(`${SITE}${path}`, { redirect: "manual" });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${WEB}${path}`);
      expect(response.headers.get("cache-control")).toBe("no-store");
    });

    it(`serves the web client for ${path.split("?")[0]} on its own host`, async () => {
      const response = await SELF.fetch(`${WEB}${path}`, { redirect: "manual" });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<div id="root">');
    });
  }

  it("answers the API the same on both hosts", async () => {
    for (const origin of [SITE, WEB]) {
      const health = await SELF.fetch(`${origin}/health`);
      expect(await health.json()).toMatchObject({ ok: true });

      // Android was built against the public site's host; the web client
      // calls its own. Neither may be redirected to the other.
      const memberships = await SELF.fetch(`${origin}/auth/memberships`, { redirect: "manual" });
      expect(memberships.status).toBe(401);

      const links = await SELF.fetch(`${origin}/.well-known/assetlinks.json`);
      expect(links.headers.get("content-type")).toContain("application/json");
    }
  });

  it("cannot be made to redirect anywhere but the web client", async () => {
    const response = await SELF.fetch(`${SITE}//evil.example/x?y=1`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location") as string).origin).toBe(WEB);
  });

  it("only splits hosts when it has two to split", () => {
    const at = (href: string) => new URL(href);
    const both = { APP_BASE_URL: SITE, WEB_BASE_URL: WEB };
    expect(webOriginFor(at(`${SITE}/settings`), both)).toBe(WEB);
    expect(webOriginFor(at(`${WEB}/settings`), both)).toBeNull();
    // dev: served from one workers.dev address, which is neither.
    expect(webOriginFor(at("https://dielys-dev.dielys.workers.dev/"), both)).toBeNull();
    expect(webOriginFor(at("http://localhost:8787/"), both)).toBeNull();
    // One host for both, or nothing usable to redirect to: as before the split.
    expect(webOriginFor(at(`${SITE}/`), { APP_BASE_URL: SITE })).toBeNull();
    expect(webOriginFor(at(`${SITE}/`), { APP_BASE_URL: SITE, WEB_BASE_URL: "" })).toBeNull();
    expect(webOriginFor(at(`${SITE}/`), { APP_BASE_URL: SITE, WEB_BASE_URL: SITE })).toBeNull();
    expect(
      webOriginFor(at(`${SITE}/`), { APP_BASE_URL: SITE, WEB_BASE_URL: "not a url" }),
    ).toBeNull();
  });
});
