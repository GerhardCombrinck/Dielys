/**
 * Plays the scenarios every client shares (`protocol/fixtures/scenarios/`,
 * ADR 0022) against this client's real replica, repository and sync engine.
 * Only the server is a fake. Android runs the same files in
 * `SharedScenariosTest.kt`; a scenario that passes here and fails there is a
 * difference between the clients, which is the thing these exist to find.
 *
 * The step vocabulary is `protocol/src/scenario.ts`. A step this runner does
 * not know throws, so a new kind of step cannot be skipped by accident.
 */
import {
  type ListMutation,
  PROTOCOL_VERSION,
  type Scenario,
  type ScenarioExpectation,
  type ScenarioStep,
  type Task,
  type TaskMutation,
} from "@dielys/protocol";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.js";
import { FakeServer } from "./fakeServer.js";
import {
  type ListCursor,
  type LocalList,
  type OutboxRow,
  type Persistence,
  Replica,
  type ReplicaData,
  type WriteBatch,
} from "./replica.js";
import { Repository } from "./repository.js";
import { SyncEngine } from "./syncEngine.js";

const scenarios = import.meta.glob<Scenario>("../../../protocol/fixtures/scenarios/*.json", {
  eager: true,
  import: "default",
});

/** What IndexedDB would hold: every batch folded in, readable back whole. */
class MemoryPersistence implements Persistence {
  private readonly lists = new Map<string, LocalList>();
  private readonly tasks = new Map<string, Task>();
  private readonly cursors = new Map<string, ListCursor>();
  private readonly outbox = new Map<string, OutboxRow>();

  write(batch: WriteBatch): void {
    for (const list of batch.putLists) this.lists.set(list.id, list);
    for (const task of batch.putTasks) this.tasks.set(task.id, task);
    for (const cursor of batch.putCursors) this.cursors.set(cursor.listId, cursor);
    for (const row of batch.putOutbox) this.outbox.set(row.key, row);
    for (const key of batch.deleteOutbox) this.outbox.delete(key);
    for (const listId of batch.forgetLists) {
      this.lists.delete(listId);
      this.cursors.delete(listId);
      for (const [id, task] of this.tasks) if (task.listId === listId) this.tasks.delete(id);
    }
  }

  snapshot(): ReplicaData {
    return {
      lists: [...this.lists.values()],
      tasks: [...this.tasks.values()],
      cursors: [...this.cursors.values()],
      outbox: [...this.outbox.values()],
    };
  }
}

const DEVICE = "this-device";

/** One device and one fake server, for the length of one scenario. */
class Runner {
  private readonly server = new FakeServer();
  private readonly storage = new MemoryPersistence();
  private replica = new Replica(this.storage);
  /** A millisecond per read, so ids minted in a row sort in the order they were
   * made, as Android's test clock does. Two tasks at the same position fall
   * back to id order, and that must not depend on how fast the test ran. */
  private clock = 1_760_000_000_000;
  private readonly now = (): number => this.clock++;
  private repo = new Repository(this.replica, DEVICE, () => {}, this.now);
  private engine = new SyncEngine(this.replica, this.server);
  private readonly lists = new Map<string, string>();
  private readonly tasks = new Map<string, string>();
  private theirKeys = 0;

  private list(alias: string): string {
    const id = this.lists.get(alias);
    if (id === undefined) throw new Error(`no list "${alias}"`);
    return id;
  }

  private task(alias: string): string {
    const id = this.tasks.get(alias);
    if (id === undefined) throw new Error(`no task "${alias}"`);
    return id;
  }

  async play(step: ScenarioStep, at: string): Promise<void> {
    if ("do" in step) return this.act(step);
    if ("server" in step) return this.setServer(step);
    if ("theirs" in step) return this.theirs(step);
    if ("sync" in step) {
      expect(await this.engine.sync(), at).toBe(step.sync);
      return;
    }
    if ("restart" in step) return this.restart();
    if ("deliver" in step) {
      const log = this.server.changelogs.get(this.list(step.list)) ?? [];
      const change = log.find((c) => c.seq === step.deliver);
      if (change === undefined) throw new Error(`the server has no change ${step.deliver}`);
      expect(this.replica.apply(change), at).toBe(step.outcome);
      return;
    }
    if ("expect" in step) return this.check(step.expect, at);
    throw new Error(`a step this runner does not know: ${JSON.stringify(step)}`);
  }

  private act(step: Extract<ScenarioStep, { do: string }>): void {
    switch (step.do) {
      case "createList":
        this.lists.set(step.as, this.repo.createList(step.title));
        return;
      case "renameList":
        this.repo.renameList(this.list(step.list), step.title);
        return;
      case "addTask":
        this.tasks.set(
          step.as,
          this.repo.addTask(this.list(step.list), step.title, step.top ?? false),
        );
        return;
      case "renameTask":
        this.repo.renameTask(this.task(step.task), step.title);
        return;
      case "setDone":
        this.repo.setDone(this.task(step.task), step.done);
        return;
      case "setStarred":
        this.repo.setStarred(this.task(step.task), step.starred);
        return;
      case "deleteTask":
        this.repo.deleteTask(this.task(step.task));
        return;
    }
  }

  private setServer(step: Extract<ScenarioStep, { server: string }>): void {
    switch (step.server) {
      case "offline":
        this.server.offline = true;
        return;
      case "online":
        this.server.offline = false;
        return;
      case "loseNextResponse":
        this.server.loseNextResponse = true;
        return;
      case "rejectNextMutation":
        this.server.rejectNextMutation = true;
        return;
      case "sessionExpired":
        this.server.refuse = new ApiError(401, "unauthorized");
        return;
      case "pageSize":
        this.server.pageSize = step.size;
        return;
    }
  }

  private theirs(step: Extract<ScenarioStep, { theirs: string }>): void {
    const listId = this.list(step.list);
    const base = {
      type: "mutate" as const,
      protocolVersion: PROTOCOL_VERSION,
      listId,
      idempotencyKey: `their-key-${++this.theirKeys}`,
      deviceId: "other-device",
    };
    if (step.theirs === "list") {
      const mutation: ListMutation = {
        ...base,
        entityType: "list",
        entityId: listId,
        patch: step.patch,
      };
      this.server.record(listId, mutation);
      return;
    }
    let entityId = this.tasks.get(step.task);
    if (entityId === undefined) {
      entityId = `their-task-${step.task}`;
      this.tasks.set(step.task, entityId);
    }
    const mutation: TaskMutation = { ...base, entityType: "task", entityId, patch: step.patch };
    this.server.record(listId, mutation);
  }

  /** The tab is closed and opened again: everything is read back from storage. */
  private restart(): void {
    this.replica = new Replica(this.storage);
    this.replica.load(this.storage.snapshot());
    this.repo = new Repository(this.replica, DEVICE, () => {}, this.now);
    this.engine = new SyncEngine(this.replica, this.server);
  }

  private check(expected: ScenarioExpectation, at: string): void {
    if (expected.lists !== undefined) {
      const titles = this.replica
        .allLists()
        .flatMap((l) => (l.list !== null && l.list.deletedAt === null ? [l.list.title] : []));
      expect(titles.sort(), `${at}: lists`).toEqual([...expected.lists].sort());
    }
    for (const [alias, want] of Object.entries(expected.tasks ?? {})) {
      const shown = this.replica
        .tasksIn(this.list(alias))
        .filter((t) => t.deletedAt === null)
        .sort((a, b) => compare(a.position, b.position) || compare(a.id, b.id));
      const where = `${at}: tasks in "${alias}"`;
      expect(
        shown.map((t) => t.title),
        where,
      ).toEqual(want.map((t) => (typeof t === "string" ? t : t.title)));
      want.forEach((t, i) => {
        if (typeof t === "string") return;
        const { title: _title, ...fields } = t;
        expect(shown[i], `${where}, "${t.title}"`).toMatchObject(fields);
      });
    }
    if (expected.pending !== undefined) {
      expect(this.replica.pendingCount(), `${at}: pending`).toBe(expected.pending);
    }
    if (expected.stuck !== undefined) {
      expect(this.replica.stuckCount(), `${at}: stuck`).toBe(expected.stuck);
    }
    for (const [alias, cursor] of Object.entries(expected.cursor ?? {})) {
      expect(this.replica.cursor(this.list(alias)), `${at}: cursor of "${alias}"`).toBe(cursor);
    }
    const server = expected.server ?? {};
    for (const [alias, count] of Object.entries(server.changes ?? {})) {
      const log = this.server.changelogs.get(this.list(alias)) ?? [];
      expect(log.length, `${at}: server changes in "${alias}"`).toBe(count);
    }
    if (server.mutationsReceived !== undefined) {
      expect(this.server.sentKeys.length, `${at}: mutations received`).toBe(
        server.mutationsReceived,
      );
    }
    if (server.distinctKeys !== undefined) {
      expect(new Set(this.server.sentKeys).size, `${at}: distinct keys`).toBe(server.distinctKeys);
    }
  }
}

/** Plain code-unit order, which is what a position sorts by (F5.5). */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

describe("the scenarios every client shares (ADR 0022)", () => {
  const entries = Object.entries(scenarios);

  it("finds the scenario files", () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  for (const [path, scenario] of entries) {
    const file = path.split("/").at(-1) ?? path;
    it(`${file}: ${scenario.name}`, async () => {
      const runner = new Runner();
      for (const [index, step] of scenario.steps.entries()) {
        await runner.play(step, `step ${index + 1} ${JSON.stringify(step)}`);
      }
    });
  }
});
