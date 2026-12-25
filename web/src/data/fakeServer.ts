/**
 * A server small enough to hold in a test: a changelog per list with a seq, an
 * idempotency map that answers a resend with the original result, and switches
 * for the ways a network fails. The web counterpart of Android's
 * `FakeSyncApi.kt`.
 *
 * Not the server: that has its own suite against the real runtime. This is what
 * makes "the network went away mid-drain" one boolean in a test. Used by
 * `syncEngine.test.ts` and by `scenarios.test.ts`, which plays the scenarios
 * every client shares (`protocol/fixtures/scenarios/`).
 */
import type {
  CatchUpResponse,
  ChangeEnvelope,
  Membership,
  Mutation,
  MutationAck,
  SetListNotifyRequest,
  SetListPositionRequest,
  Task,
  TaskList,
} from "@dielys/protocol";
import { ApiError } from "../api/client.js";
import type { SyncApi } from "./syncEngine.js";

export class FakeServer implements SyncApi {
  offline = false;
  refuse: ApiError | null = null;
  /** Applies the next mutation and then loses the answer: a process killed
   * mid-drain, or a connection that dropped after the server committed (H3.4, H3.10). */
  loseNextResponse = false;
  /** Refuses the next mutation with a 400, which no retry can fix. */
  rejectNextMutation = false;
  pageSize = 500;
  readonly changelogs = new Map<string, ChangeEnvelope[]>();
  readonly members = new Map<string, Membership>();
  readonly sentKeys: string[] = [];
  /** How often each was asked, so a test can tell a targeted pull from a full sync. */
  membershipsCalls = 0;
  readonly changesCalls: string[] = [];
  /** Lists the server has no recorded head for (`maxSeq: null`). */
  readonly noHead = new Set<string>();
  private readonly seen = new Map<string, MutationAck>();
  private clock = 0;

  private check(): void {
    if (this.offline) throw new TypeError("Failed to fetch");
    if (this.refuse !== null) throw this.refuse;
  }

  async memberships(): Promise<Membership[]> {
    this.check();
    this.membershipsCalls += 1;
    return [...this.members.values()].map((m) => ({
      ...m,
      maxSeq: this.noHead.has(m.listId) ? null : (this.changelogs.get(m.listId)?.length ?? 0),
    }));
  }

  async changes(listId: string, since: number): Promise<CatchUpResponse> {
    this.check();
    this.changesCalls.push(listId);
    const log = this.changelogs.get(listId) ?? [];
    const after = log.filter((c) => c.seq > since);
    const page = after.slice(0, this.pageSize);
    return {
      type: "catch-up-response",
      listId,
      since,
      changes: page,
      maxSeq: log.length,
      truncated: after.length > page.length,
    };
  }

  async claim(listId: string): Promise<unknown> {
    this.check();
    this.members.set(listId, {
      listId,
      role: "owner",
      position: null,
      memberCount: 1,
      maxSeq: null,
      notify: [],
    });
    this.changelogs.set(listId, this.changelogs.get(listId) ?? []);
    return { listId, alreadyMember: false };
  }

  async setListNotify(request: SetListNotifyRequest): Promise<unknown> {
    this.check();
    const m = this.members.get(request.listId);
    if (m !== undefined) this.members.set(request.listId, { ...m, notify: request.events });
    return {};
  }

  async setListPosition(request: SetListPositionRequest): Promise<unknown> {
    this.check();
    const m = this.members.get(request.listId);
    if (m !== undefined) this.members.set(request.listId, { ...m, position: request.position });
    return {};
  }

  async mutate(listId: string, mutation: Mutation): Promise<MutationAck> {
    this.check();
    this.sentKeys.push(mutation.idempotencyKey);
    if (this.rejectNextMutation) {
      this.rejectNextMutation = false;
      throw new ApiError(400, "malformed");
    }
    const previous = this.seen.get(mutation.idempotencyKey);
    if (previous !== undefined) return { ...previous, duplicate: true };
    if (!this.members.has(listId)) throw new ApiError(403, "forbidden");
    const change = this.record(listId, mutation);
    const ack: MutationAck = {
      type: "ack",
      idempotencyKey: mutation.idempotencyKey,
      change,
      duplicate: false,
    };
    this.seen.set(mutation.idempotencyKey, ack);
    if (this.loseNextResponse) {
      this.loseNextResponse = false;
      throw new TypeError("connection reset after apply");
    }
    return ack;
  }

  /** Another device's edit, straight into the changelog. */
  record(listId: string, mutation: Mutation): ChangeEnvelope {
    const log = this.changelogs.get(listId) ?? [];
    this.changelogs.set(listId, log);
    const updatedAt = new Date(Date.UTC(2026, 8, 21, 0, 0, this.clock++)).toISOString();
    const base = {
      seq: log.length + 1,
      listId,
      idempotencyKey: mutation.idempotencyKey,
      deviceId: mutation.deviceId,
      serverTimestamp: updatedAt,
      authorUserId: "me",
    };
    const existing = [...log].reverse().find((c) => c.entity.id === mutation.entityId)?.entity;
    let change: ChangeEnvelope;
    if (mutation.entityType === "task") {
      const entity: Task = {
        id: mutation.entityId,
        listId,
        title: "",
        done: false,
        starred: false,
        position: "a0",
        deletedAt: null,
        ...(existing as Task | undefined),
        ...mutation.patch,
        updatedAt,
      } as Task;
      change = { ...base, entityType: "task", entity };
    } else {
      const entity: TaskList = {
        id: mutation.entityId,
        title: "",
        backgroundPhotoUrl: null,
        archived: false,
        deletedAt: null,
        ...(existing as TaskList | undefined),
        ...mutation.patch,
        updatedAt,
      } as TaskList;
      change = { ...base, entityType: "list", entity };
    }
    log.push(change);
    return change;
  }
}
