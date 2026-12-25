/**
 * The offline scenarios (H3) this client can reach, against a fake server
 * that keeps a real changelog and can be taken offline or made to refuse
 * (`fakeServer.ts`). The scenarios every client must pass are in
 * `scenarios.test.ts`; what is here is this client's own.
 */
import type { Mutation, Task } from "@dielys/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.js";
import { FakeServer } from "./fakeServer.js";
import { Replica } from "./replica.js";
import { Repository } from "./repository.js";
import { classify, SyncEngine } from "./syncEngine.js";

let server: FakeServer;
let replica: Replica;
let engine: SyncEngine;
let repo: Repository;

beforeEach(() => {
  server = new FakeServer();
  replica = new Replica();
  engine = new SyncEngine(replica, server);
  repo = new Repository(replica, "this-device", () => {});
});

async function createSyncedList(title = "Shop"): Promise<string> {
  const id = repo.createList(title);
  expect(await engine.sync()).toBe("success");
  return id;
}

/** Another device's edit, written straight into the server's changelog. */
function theirs(
  listId: string,
  entityId: string,
  patch: object,
  entityType: "task" | "list" = "task",
): void {
  server.record(listId, {
    type: "mutate",
    protocolVersion: 2,
    listId,
    idempotencyKey: `theirs-${entityId}-${Math.random()}`,
    deviceId: "other",
    entityId,
    entityType,
    patch,
  } as Mutation);
}

describe("local-first writes", () => {
  it("shows an edit before the server has heard of it", () => {
    const listId = repo.createList("Shop");
    const taskId = repo.addTask(listId, "Milk", false);
    expect(replica.getList(listId)?.list?.title).toBe("Shop");
    expect(replica.getTask(taskId)?.title).toBe("Milk");
    expect(replica.pendingCount()).toBe(3); // claim, name, task
  });

  it("claims a list before naming it, and names it before filling it", async () => {
    const listId = repo.createList("Shop");
    repo.addTask(listId, "Milk", false);
    expect(await engine.drain()).toBe("success");
    const log = server.changelogs.get(listId) ?? [];
    expect(log.map((c) => c.entityType)).toEqual(["list", "task"]);
    expect(replica.cursor(listId)).toBe(2);
    expect(replica.pendingCount()).toBe(0);
  });
});

describe("archiving a list (ADR 0014)", () => {
  it("archives and restores through the changelog, as a value rather than a null", async () => {
    const listId = await createSyncedList("Kampeer");

    repo.archiveList(listId);
    expect(replica.getList(listId)?.list?.archived).toBe(true);
    expect(await engine.drain()).toBe("success");

    repo.restoreList(listId, false);
    expect(await engine.drain()).toBe("success");
    const last = server.changelogs.get(listId)?.at(-1);
    expect(last?.entityType === "list" && last.entity.archived).toBe(false);
    expect(replica.getList(listId)?.list?.archived).toBe(false);
  });

  it("restoring with untick clears every tick in the same commit", async () => {
    const listId = await createSyncedList("Kampeer");
    const tent = repo.addTask(listId, "Tent", false);
    const gas = repo.addTask(listId, "Gas", false);
    repo.setDone(tent, true);
    repo.archiveList(listId);
    expect(await engine.drain()).toBe("success");

    repo.restoreList(listId, true);
    // The restore and the one untick, queued together.
    expect(replica.pendingCount()).toBe(2);
    expect(replica.getTask(tent)?.done).toBe(false);
    expect(replica.getTask(gas)?.done).toBe(false);

    expect(await engine.drain()).toBe("success");
    const log = server.changelogs.get(listId) ?? [];
    const tentNow = log.filter((c) => c.entityType === "task" && c.entity.id === tent).at(-1);
    expect(tentNow?.entityType === "task" && tentNow.entity.done).toBe(false);
  });

  it("restoring without untick leaves the ticks alone", () => {
    const listId = repo.createList("Kampeer");
    const tent = repo.addTask(listId, "Tent", false);
    repo.setDone(tent, true);
    repo.archiveList(listId);

    repo.restoreList(listId, false);
    expect(replica.getTask(tent)?.done).toBe(true);
    expect(replica.getList(listId)?.list?.archived).toBe(false);
  });
});

describe("offline (H3)", () => {
  it("keeps edits made offline and sends them once back online (H3.1)", async () => {
    const listId = await createSyncedList();
    server.offline = true;
    const taskId = repo.addTask(listId, "Bread", false);
    repo.setStarred(taskId, true);

    expect(await engine.sync()).toBe("retry");
    expect(replica.getTask(taskId)?.starred).toBe(true);
    expect(replica.pendingCount()).toBe(2);

    server.offline = false;
    expect(await engine.sync()).toBe("success");
    expect(replica.pendingCount()).toBe(0);
    const onServer = server.changelogs.get(listId)?.at(-1)?.entity as Task;
    expect(onServer).toMatchObject({ id: taskId, title: "Bread", starred: true });
  });

  it("resends a lost ack with the same idempotency key (F5.2, H3.4)", async () => {
    const listId = await createSyncedList();
    repo.addTask(listId, "Eggs", false);
    const key = replica.nextPending()?.key as string;

    // The server applies it, but the answer never arrives.
    const mutate = server.mutate.bind(server);
    server.mutate = async (id, m) => {
      await mutate(id, m);
      throw new TypeError("connection reset");
    };
    expect(await engine.drain()).toBe("retry");
    expect(replica.nextPending()?.key).toBe(key);

    server.mutate = mutate;
    expect(await engine.drain()).toBe("success");
    expect(server.sentKeys.filter((k) => k === key)).toHaveLength(2);
    expect(server.changelogs.get(listId)?.filter((c) => c.entityType === "task")).toHaveLength(1);
  });

  it("parks a refused edit and carries on with the rest", async () => {
    const listId = await createSyncedList();
    const refused = repo.addTask(listId, "Keep", false);
    server.members.delete(listId); // removed from the list while this was queued
    const other = repo.createList("Other");
    const fine = repo.addTask(other, "Also keep", false);

    expect(await engine.drain()).toBe("success");
    expect(replica.stuckCount()).toBe(1);
    expect(replica.pendingCount()).toBe(0);
    // Parked, not dropped: what was typed stays on screen.
    expect(replica.getTask(refused)?.title).toBe("Keep");
    expect(server.changelogs.get(other)?.at(-1)?.entity.id).toBe(fine);
  });

  it("stops without dropping anything when the session is over", async () => {
    const listId = await createSyncedList();
    repo.addTask(listId, "Tea", false);
    server.refuse = new ApiError(401, "unauthorized");
    expect(await engine.drain()).toBe("session-expired");
    expect(replica.pendingCount()).toBe(1);
  });
});

describe("pulling", () => {
  it("finds a list shared with this account and pulls it by pages", async () => {
    server.members.set("shared", {
      listId: "shared",
      role: "member",
      position: null,
      memberCount: 2,
      maxSeq: null,
      notify: [],
    });
    const other = (entityId: string, patch: object, type: "task" | "list" = "task") =>
      server.record("shared", {
        type: "mutate",
        protocolVersion: 1,
        listId: "shared",
        idempotencyKey: `other-${entityId}-${Math.random()}`,
        deviceId: "other",
        entityId,
        entityType: type,
        patch,
      } as Mutation);
    other("shared", { title: "Theirs" }, "list");
    for (let i = 0; i < 5; i++) other(`t${i}`, { title: `item ${i}`, position: `a${i}` });
    server.pageSize = 2;

    expect(await engine.sync()).toBe("success");
    expect(replica.getList("shared")?.list?.title).toBe("Theirs");
    expect(replica.getList("shared")?.role).toBe("member");
    expect(replica.tasksIn("shared")).toHaveLength(5);
    expect(replica.cursor("shared")).toBe(6);
  });

  it("fills a gap an ack reveals instead of skipping it (F5.6)", async () => {
    const listId = await createSyncedList();
    // Someone else edits while this browser is not listening...
    server.record(listId, {
      type: "mutate",
      protocolVersion: 1,
      listId,
      idempotencyKey: "theirs",
      deviceId: "other",
      entityId: "their-task",
      entityType: "task",
      patch: { title: "Theirs", position: "a0" },
    } as Mutation);
    // ...so this browser's next ack lands one past a seq it never saw.
    repo.addTask(listId, "Mine", false);
    expect(await engine.drain()).toBe("success");
    expect(replica.getTask("their-task")?.title).toBe("Theirs");
    expect(replica.cursor(listId)).toBe(3);
  });

  it("forgets a list this account was removed from (#60)", async () => {
    const listId = await createSyncedList();
    server.members.delete(listId);
    expect(await engine.sync()).toBe("success");
    expect(replica.getList(listId)).toBeNull();
  });
});

describe("lists the server has no head for (ADR 0017)", () => {
  const shared = (listId: string) => {
    server.members.set(listId, {
      listId,
      role: "member",
      position: null,
      memberCount: 2,
      maxSeq: null,
      notify: [],
    });
    server.noHead.add(listId);
    theirs(listId, listId, { title: "Theirs" }, "list");
  };

  it("asks once, then not again until the head moves", async () => {
    await createSyncedList();
    shared("no-head");

    // Never asked: `null` means ask, never "nothing new".
    expect(await engine.sync()).toBe("success");
    expect(server.changesCalls).toContain("no-head");
    expect(replica.getList("no-head")?.list?.title).toBe("Theirs");

    // Asked and answered. A head that is still null has had no write since.
    server.changesCalls.length = 0;
    expect(await engine.sync()).toBe("success");
    expect(await engine.sync()).toBe("success");
    expect(server.changesCalls).toEqual([]);

    // A write records a head, and a head past the cursor is pulled as ever.
    server.noHead.delete("no-head");
    theirs("no-head", "t1", { title: "Melk", position: "a0" });
    expect(await engine.sync()).toBe("success");
    expect(server.changesCalls).toEqual(["no-head"]);
    expect(replica.getTask("t1")?.title).toBe("Melk");
  });

  it("asks every list again after a reload, whatever the heads say", async () => {
    await createSyncedList();
    shared("no-head");
    expect(await engine.sync()).toBe("success");

    // A new page load: a new engine over the same stored replica.
    engine = new SyncEngine(replica, server);
    server.changesCalls.length = 0;
    expect(await engine.sync()).toBe("success");
    expect(server.changesCalls).toContain("no-head");
  });
});

describe("account signals (ADR 0017)", () => {
  afterEach(() => {
    engine.stop();
    vi.useRealTimers();
  });

  it("pulls just the list a signal names, without asking for memberships", async () => {
    const listId = await createSyncedList();
    const other = await createSyncedList("Other");
    theirs(listId, "t1", { title: "Melk", position: "a0" });
    server.membershipsCalls = 0;
    server.changesCalls.length = 0;

    engine.signal({ type: "list-changed", listId, seq: 2 });
    // The same in-flight pull the signal started.
    expect(await engine.catchUp(listId)).toBe("success");

    expect(replica.getTask("t1")?.title).toBe("Melk");
    expect(server.changesCalls).toEqual([listId]);
    expect(server.changesCalls).not.toContain(other);
    expect(server.membershipsCalls).toBe(0);
  });

  it("does nothing for a change it already has", async () => {
    const listId = await createSyncedList();
    server.membershipsCalls = 0;
    server.changesCalls.length = 0;

    // Its own write, or one its list socket delivered: the cursor is there.
    engine.signal({ type: "list-changed", listId, seq: replica.cursor(listId) });
    await Promise.resolve();

    expect(server.changesCalls).toEqual([]);
    expect(server.membershipsCalls).toBe(0);
  });

  it("finds a list it has never heard of by syncing in full", async () => {
    await createSyncedList();
    server.members.set("made-elsewhere", {
      listId: "made-elsewhere",
      role: "owner",
      position: null,
      memberCount: 1,
      maxSeq: null,
      notify: [],
    });
    theirs("made-elsewhere", "made-elsewhere", { title: "Test2" }, "list");

    engine.signal({ type: "list-changed", listId: "made-elsewhere", seq: 1 });

    await vi.waitFor(() => {
      expect(replica.getList("made-elsewhere")?.list?.title).toBe("Test2");
    });
  });

  it("syncs in full when the memberships changed, or the signal is one it does not know", async () => {
    await createSyncedList();

    server.membershipsCalls = 0;
    engine.signal({ type: "memberships-changed" });
    await vi.waitFor(() => expect(server.membershipsCalls).toBe(1));

    engine.signal({ type: "unknown" });
    await vi.waitFor(() => expect(server.membershipsCalls).toBe(2));
  });

  it("keeps trying when the pull a signal asked for fails", async () => {
    const listId = await createSyncedList();
    theirs(listId, "t1", { title: "Melk", position: "a0" });
    vi.useFakeTimers();

    server.offline = true;
    engine.signal({ type: "list-changed", listId, seq: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(replica.getTask("t1")).toBeNull();

    // Back online: the run loop's backoff, not another signal, is what retries.
    server.offline = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(replica.getTask("t1")?.title).toBe("Melk");
  });

  it("ignores a signal after it has been stopped", async () => {
    const listId = await createSyncedList();
    theirs(listId, "t1", { title: "Melk", position: "a0" });
    server.changesCalls.length = 0;
    server.membershipsCalls = 0;

    engine.stop();
    engine.signal({ type: "list-changed", listId, seq: 2 });
    engine.signal({ type: "memberships-changed" });
    await Promise.resolve();

    expect(server.changesCalls).toEqual([]);
    expect(server.membershipsCalls).toBe(0);
  });
});

describe("classify", () => {
  it("retries what can succeed later and parks what cannot", () => {
    expect(classify(new TypeError("Failed to fetch"))).toBe("retry");
    expect(classify(new ApiError(503, "internal"))).toBe("retry");
    expect(classify(new ApiError(429, "rate-limited"))).toBe("retry");
    expect(classify(new ApiError(401, "unauthorized"))).toBe("session-expired");
    expect(classify(new ApiError(403, "forbidden"))).toBe("rejected");
    expect(classify(new ApiError(400, "malformed"))).toBe("rejected");
  });
});
