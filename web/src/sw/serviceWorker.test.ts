/**
 * The service worker itself, run against stand-ins for the browser's cache and
 * network. The worker is one plain script (see its header), so it is loaded
 * here the way a browser would: as text, with its globals handed in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderServiceWorker } from "./precache.js";
import template from "./serviceWorker.js?raw";

const ORIGIN = "https://app.dielys.test";
const KEPT = ["/", "/assets/index-abc.js", "/tick_chime.wav"];

type Network = (path: string) => Promise<Response>;

interface FetchEventLike {
  request: { method: string; url: string; mode: string; headers: Headers };
  respondWith(response: Promise<Response>): void;
}

interface LifecycleEventLike {
  waitUntil(work: Promise<unknown>): void;
}

function boot(
  version: string,
  network: Network,
  stores = new Map<string, Map<string, Response>>(),
) {
  const listeners = new Map<string, (event: never) => void>();
  const asked: string[] = [];

  const fetchStandIn = (request: { url: string }) => {
    const path = new URL(request.url).pathname;
    asked.push(path);
    return network(path);
  };
  const caches = {
    async open(name: string) {
      let store = stores.get(name);
      if (store === undefined) {
        store = new Map();
        stores.set(name, store);
      }
      const held = store;
      return {
        // Like the real one: all or nothing, and a failed answer is a failure.
        async addAll(requests: { url: string }[]) {
          const answers = await Promise.all(requests.map((request) => fetchStandIn(request)));
          if (answers.some((answer) => !answer.ok)) throw new TypeError("addAll: bad response");
          requests.forEach((request, i) => {
            held.set(new URL(request.url).pathname, answers[i] as Response);
          });
        },
        async match(path: string) {
          return held.get(path)?.clone();
        },
      };
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name: string) {
      return stores.delete(name);
    },
  };
  const self = {
    location: { origin: ORIGIN },
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener(type: string, listener: (event: never) => void) {
      listeners.set(type, listener);
    },
  };
  // A worker resolves a bare path against its own address; Node's Request does not.
  class RequestStandIn {
    url: string;
    constructor(path: string) {
      this.url = new URL(path, ORIGIN).href;
    }
  }

  new Function("self", "caches", "fetch", "Request", renderServiceWorker(template, version, KEPT))(
    self,
    caches,
    fetchStandIn,
    RequestStandIn,
  );

  async function lifecycle(type: "install" | "activate") {
    let work: Promise<unknown> = Promise.resolve();
    const event: LifecycleEventLike = {
      waitUntil(promise) {
        work = promise;
      },
    };
    (listeners.get(type) as unknown as (event: LifecycleEventLike) => void)(event);
    await work;
  }

  /** The worker's answer, or null when it left the request to the browser. */
  function request(
    path: string,
    init: { method?: string; mode?: string; origin?: string; range?: string } = {},
  ): Promise<Response> | null {
    let answer: Promise<Response> | null = null;
    const headers = new Headers();
    if (init.range !== undefined) headers.set("range", init.range);
    const event: FetchEventLike = {
      request: {
        method: init.method ?? "GET",
        url: `${init.origin ?? ORIGIN}${path}`,
        mode: init.mode ?? "cors",
        headers,
      },
      respondWith(response) {
        answer = response;
      },
    };
    (listeners.get("fetch") as unknown as (event: FetchEventLike) => void)(event);
    return answer;
  }

  return { lifecycle, request, asked, stores };
}

/** A server that has every kept file, and answers any other page itself. */
const online: Network = async (path) => new Response(`server:${path}`);
const offline: Network = async () => {
  throw new TypeError("Failed to fetch");
};

/** Installs against a working network, then swaps the network for `after`. */
async function installed(after: Network) {
  let network = online;
  const worker = boot("v1", (path) => network(path));
  await worker.lifecycle("install");
  worker.asked.length = 0;
  network = after;
  return worker;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("install and activate", () => {
  it("keeps every listed file under this version's own cache", async () => {
    const worker = boot("v1", online);
    await worker.lifecycle("install");
    expect([...(worker.stores.get("dielys-shell-v1")?.keys() ?? [])].sort()).toEqual(KEPT);
  });

  it("fails the install when a file cannot be fetched, leaving the old worker in charge", async () => {
    const worker = boot("v1", async (path) =>
      path === "/tick_chime.wav" ? new Response(null, { status: 404 }) : new Response("ok"),
    );
    await expect(worker.lifecycle("install")).rejects.toThrow();
  });

  it("drops an older version's files on activate, and nothing that is not its own", async () => {
    const stores = new Map<string, Map<string, Response>>([
      ["dielys-shell-old", new Map()],
      ["something-else", new Map()],
    ]);
    const worker = boot("v2", online, stores);
    await worker.lifecycle("install");
    await worker.lifecycle("activate");
    expect([...stores.keys()].sort()).toEqual(["dielys-shell-v2", "something-else"]);
  });
});

describe("a page load", () => {
  it("is the server's answer when there is one", async () => {
    const worker = await installed(async (path) => new Response(`fresh:${path}`));
    const answer = await worker.request("/lists/abc", { mode: "navigate" });
    expect(await answer?.text()).toBe("fresh:/lists/abc");
  });

  it("is the kept shell with no network, whatever the address", async () => {
    const worker = await installed(offline);
    const answer = await worker.request("/lists/abc", { mode: "navigate" });
    expect(await answer?.text()).toBe("server:/");
  });

  it("is the kept shell when the server answers 5xx", async () => {
    const worker = await installed(async () => new Response("down", { status: 503 }));
    const answer = await worker.request("/", { mode: "navigate" });
    expect(await answer?.text()).toBe("server:/");
  });

  it("passes a 4xx through, which is the server's to give", async () => {
    const worker = await installed(async () => new Response("gone", { status: 404 }));
    const answer = await worker.request("/nope", { mode: "navigate" });
    expect(answer === null ? null : (await answer).status).toBe(404);
  });

  it("is the kept shell when the network does not answer in time", async () => {
    vi.useFakeTimers();
    const worker = await installed(() => new Promise<Response>(() => {}));
    const answer = worker.request("/", { mode: "navigate" });
    await vi.advanceTimersByTimeAsync(4000);
    expect(await (await answer)?.text()).toBe("server:/");
  });
});

describe("everything else", () => {
  it("answers the client's own files from the kept copy without the network", async () => {
    const worker = await installed(offline);
    const answer = await worker.request("/assets/index-abc.js");
    expect(await answer?.text()).toBe("server:/assets/index-abc.js");
    expect(worker.asked).toEqual([]);
  });

  it("leaves the API, other sites and anything that is not a GET alone", async () => {
    const worker = await installed(online);
    expect(worker.request("/lists/abc/changes")).toBeNull();
    expect(worker.request("/auth/refresh", { method: "POST" })).toBeNull();
    expect(worker.request("/", { method: "POST", mode: "navigate" })).toBeNull();
    expect(worker.request("/assets/index-abc.js", { origin: "https://elsewhere.test" })).toBeNull();
  });

  it("answers a byte-range request for a kept file with that range", async () => {
    const worker = await installed(offline);
    // "server:/tick_chime.wav" — bytes 7 to 10 are "/tic".
    const answer = await worker.request("/tick_chime.wav", { range: "bytes=7-10" });
    expect(answer?.status).toBe(206);
    expect(answer?.headers.get("content-range")).toBe("bytes 7-10/22");
    expect(await answer?.text()).toBe("/tic");
  });

  it("answers an open-ended range to the end of the file", async () => {
    const worker = await installed(offline);
    const answer = await worker.request("/tick_chime.wav", { range: "bytes=18-" });
    expect(answer?.headers.get("content-range")).toBe("bytes 18-21/22");
    expect(await answer?.text()).toBe(".wav");
  });
});
