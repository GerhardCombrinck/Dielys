/*
 * The web client's service worker (ADR 0021). It exists for one thing: a copy
 * of Die Lys on a phone's home screen must start with no signal, because the
 * lists are already on the device (ADR 0011) and are no use if the page that
 * shows them cannot load.
 *
 * It keeps the client's own files and nothing else: no API answer, no list
 * content, nothing that belongs to an account. Requests it does not recognise
 * are left to the browser as if it were not here.
 *
 * This file is a template. `vite.config.ts` fills in the two placeholders
 * below at build time and writes the result to `/sw.js`; `precache.ts` decides
 * which files are listed. It is plain JavaScript, self-contained, and outside
 * what `tsc` checks, because a worker's globals are not a page's.
 */

/** Changes whenever any kept file does, so a deploy installs a new worker. */
const VERSION = "__VERSION__";
/** Paths of the client's files: `/` (the shell) and what it loads. */
const PRECACHE = __PRECACHE__;

const CACHE_PREFIX = "dielys-shell-";
const CACHE = `${CACHE_PREFIX}${VERSION}`;
const SHELL = "/";
/** How long a page load waits for the network before using the kept shell.
 * Covers the shop with one bar, where a request neither fails nor answers. */
const NAVIGATION_TIMEOUT_MS = 4000;

const kept = new Set(PRECACHE);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // "reload": straight from the server, never the browser's HTTP cache,
      // or a worker could keep a file older than the one it was built with.
      .then((cache) => cache.addAll(PRECACHE.map((path) => new Request(path, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(page(request));
    return;
  }
  if (kept.has(url.pathname)) event.respondWith(file(request, url.pathname));
});

/**
 * A page load asks the server first, so a deploy shows on the next open and
 * the server still decides what each address is (a static page, a redirect,
 * the shell). The kept shell answers only when the server cannot: no network,
 * no answer in time, or a 5xx.
 */
async function page(request) {
  try {
    const response = await withTimeout(fetch(request), NAVIGATION_TIMEOUT_MS);
    if (response.status < 500) return response;
    return (await keptCopy(SHELL)) ?? response;
  } catch {
    return (await keptCopy(SHELL)) ?? Response.error();
  }
}

/** The client's own files are named by their content, so the kept copy is
 * always the right one; the network is only for a copy that went missing. */
async function file(request, path) {
  const cached = await keptCopy(path);
  if (cached === undefined) return fetch(request);
  const range = request.headers.get("range");
  return range === null ? cached : slice(cached, range);
}

async function keptCopy(path) {
  const cache = await caches.open(CACHE);
  return cache.match(path, { ignoreVary: true });
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Safari asks for a sound in byte ranges and will not play a plain 200. This
 * answers a `Range` request from the kept copy the way a server would, so the
 * tick chime still plays offline.
 */
async function slice(response, range) {
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  if (match === null) return response;
  const body = await response.arrayBuffer();
  const start = Number(match[1]);
  const end =
    match[2] === "" ? body.byteLength - 1 : Math.min(Number(match[2]), body.byteLength - 1);
  if (start > end) {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${body.byteLength}` },
    });
  }
  return new Response(body.slice(start, end + 1), {
    status: 206,
    headers: {
      "content-type": response.headers.get("content-type") ?? "application/octet-stream",
      "content-range": `bytes ${start}-${end}/${body.byteLength}`,
      "content-length": String(end - start + 1),
      "accept-ranges": "bytes",
    },
  });
}
