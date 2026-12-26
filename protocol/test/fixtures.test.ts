import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAGIC_CODE_LENGTH,
  MAGIC_LINK_PURPOSES,
  MAX_PASSWORD_LENGTH,
  type MembershipsResponse,
  MIN_PASSWORD_LENGTH,
  NOTIFY_EVENTS,
  type PasswordStatusResponse,
  type RequestMagicLinkRequest,
  type SetListNotifyRequest,
  type SetPasswordRequest,
  type VerifyMagicCodeRequest,
  type WsTicketResponse,
} from "../src/auth.js";
import {
  APNS_ENVIRONMENTS,
  MAX_APNS_TOKEN_LENGTH,
  MAX_FCM_TOKEN_LENGTH,
  PUSH_TYPE_SYNC,
} from "../src/push.js";
import {
  type AccountSignal,
  SIGNAL_LIST_CHANGED,
  SIGNAL_MEMBERSHIPS_CHANGED,
} from "../src/signal.js";
import {
  type ChangeEnvelope,
  type ClientMessage,
  MAX_POSITION_LENGTH,
  MAX_TITLE_LENGTH,
  type Mutation,
  type ServerMessage,
} from "../src/types.js";
import { PROTOCOL_VERSION } from "../src/version.js";

/**
 * F4: every fixture MUST parse and round-trip without data loss. This is the
 * mechanism that fails a build instead of failing in a shop — the Kotlin
 * suite must run the same check against the same files.
 *
 * `fixtures/changes/` holds ChangeEnvelope payloads; `fixtures/messages/`
 * holds whole wire messages, which carry a `type` discriminator;
 * `fixtures/auth/` holds plain-HTTP auth request/response shapes (ADR 0009 is
 * the first of these — most of `auth.ts` predates this directory and has no
 * fixture yet); `fixtures/signals/` holds what the account socket sends
 * (ADR 0017).
 */

const fixturesDir = join(import.meta.dirname, "..", "fixtures");

function load(subdir: string): Array<{ file: string; raw: string; parsed: unknown }> {
  const dir = join(fixturesDir, subdir);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((file) => {
      const raw = readFileSync(join(dir, file), "utf-8");
      return { file, raw, parsed: JSON.parse(raw) as unknown };
    });
}

const changeFixtures = load("changes");
const messageFixtures = load("messages");
const pushFixtures = load("push");
const authFixtures = load("auth");
const voiceFixtures = load("voice");
const signalFixtures = load("signals");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("protocol fixtures round-trip (F4)", () => {
  it("has fixtures in both directories", () => {
    expect(changeFixtures.length).toBeGreaterThan(0);
    expect(messageFixtures.length).toBeGreaterThan(0);
  });

  for (const { file, parsed } of [
    ...changeFixtures,
    ...messageFixtures,
    ...pushFixtures,
    ...authFixtures,
    ...voiceFixtures,
    ...signalFixtures,
  ]) {
    it(`${file} round-trips through JSON without data loss`, () => {
      expect(JSON.parse(JSON.stringify(parsed))).toEqual(parsed);
    });
  }
});

/**
 * M1 is the one payload contract in this protocol that is about what must
 * *not* be there. The key lists below are the whole rule: a wake push carries
 * three keys, and a task title added to it would fail here rather than reach
 * Google's or Apple's servers.
 */
describe("wake push fixtures carry nothing but a hint to sync (M1)", () => {
  // Every fixture in `push/` is one of these or a registration, below: a file
  // that is neither fails the last test here.
  const wakeFixtures = pushFixtures.filter((f) => f.file.startsWith("sync-wake"));

  it("has a fixture for each push service", () => {
    expect(wakeFixtures.map((f) => f.file).sort()).toEqual([
      "sync-wake-apns.json",
      "sync-wake.json",
    ]);
  });

  for (const { file, parsed } of wakeFixtures) {
    it(file, () => {
      expect(isRecord(parsed)).toBe(true);
      const payload = { ...(parsed as Record<string, unknown>) };

      if (file === "sync-wake-apns.json") {
        // Apple's own envelope (ADR 0023), and nothing in it but the flag that
        // makes this a background push: no alert, no badge, no sound.
        expect(payload.aps).toEqual({ "content-available": 1 });
        delete payload.aps;
      }

      expect(Object.keys(payload).sort()).toEqual(["listId", "seq", "type"]);
      expect(payload.type).toBe(PUSH_TYPE_SYNC);
      expect(typeof payload.listId).toBe("string");
      // FCM's `data` is map<string, string> — a JSON number cannot travel in
      // it, so `seq` is a decimal string the client parses back. APNs carries
      // the same string, so the hint is one shape on both.
      expect(typeof payload.seq).toBe("string");
      expect(Number.isSafeInteger(Number(payload.seq))).toBe(true);
    });
  }

  it("the two services carry the same hint", () => {
    const [apns, fcm] = ["sync-wake-apns.json", "sync-wake.json"].map((name) => {
      const found = wakeFixtures.find((f) => f.file === name);
      const { aps: _aps, ...hint } = (found?.parsed ?? {}) as Record<string, unknown>;
      return hint;
    });
    expect(apns).toEqual(fcm);
  });
});

/**
 * `POST /devices/token`: one of two shapes, never both, and neither with a
 * device id in it — the device is the one the access token names (M2).
 */
describe("device registration fixtures name a token and nothing else (M2)", () => {
  const registrations = pushFixtures.filter((f) => f.file.startsWith("register-device"));

  it("has a fixture for each push service", () => {
    expect(registrations.map((f) => f.file).sort()).toEqual([
      "register-device-apns.json",
      "register-device-fcm.json",
    ]);
  });

  it("register-device-fcm.json", () => {
    const body = registrations.find((f) => f.file === "register-device-fcm.json")?.parsed;
    expect(isRecord(body)).toBe(true);
    const request = body as Record<string, unknown>;
    expect(Object.keys(request)).toEqual(["fcmToken"]);
    expect(typeof request.fcmToken).toBe("string");
    expect((request.fcmToken as string).length).toBeLessThanOrEqual(MAX_FCM_TOKEN_LENGTH);
  });

  it("register-device-apns.json", () => {
    const body = registrations.find((f) => f.file === "register-device-apns.json")?.parsed;
    expect(isRecord(body)).toBe(true);
    const request = body as Record<string, unknown>;
    expect(Object.keys(request).sort()).toEqual(["apnsEnvironment", "apnsToken"]);
    expect(request.apnsToken).toMatch(/^([0-9a-f]{2})+$/);
    expect((request.apnsToken as string).length).toBeLessThanOrEqual(MAX_APNS_TOKEN_LENGTH);
    expect(APNS_ENVIRONMENTS).toContain(request.apnsEnvironment);
  });

  it("every file in push/ is a wake or a registration", () => {
    const known = pushFixtures.filter(
      (f) => f.file.startsWith("sync-wake") || f.file.startsWith("register-device"),
    );
    expect(known.length).toBe(pushFixtures.length);
  });
});

/**
 * The same kind of rule as M1, for the same reason (ADR 0017): a signal names
 * what moved and nothing else. Each key list below is complete, so a list name
 * added to one fails here.
 */
describe("account signal fixtures carry nothing but a hint to sync (ADR 0017)", () => {
  // Every member of AccountSignal, listed by hand: a new signal with no
  // fixture, or a fixture with no key list, fails here.
  const keys: Record<AccountSignal["type"], string[]> = {
    [SIGNAL_LIST_CHANGED]: ["listId", "seq", "type"],
    [SIGNAL_MEMBERSHIPS_CHANGED]: ["type"],
  };

  const types = signalFixtures.map((f) => (isRecord(f.parsed) ? f.parsed["type"] : undefined));
  for (const type of Object.keys(keys)) {
    it(`has a fixture for "${type}"`, () => {
      expect(types).toContain(type);
    });
  }

  for (const { file, parsed } of signalFixtures) {
    it(file, () => {
      expect(isRecord(parsed)).toBe(true);
      const signal = parsed as Record<string, unknown>;
      const expected = keys[signal["type"] as AccountSignal["type"]];
      expect(expected).toBeDefined();
      expect(Object.keys(signal).sort()).toEqual(expected);
      if (signal["type"] === SIGNAL_LIST_CHANGED) {
        expect(typeof signal["listId"]).toBe("string");
        // A JSON number here, unlike the wake push: this never goes through FCM.
        expect(Number.isSafeInteger(signal["seq"])).toBe(true);
      }
    });
  }
});

describe("voice fixtures have their declared shape", () => {
  for (const { file, parsed } of voiceFixtures) {
    it(file, () => {
      const record = parsed as Record<string, unknown>;
      if (file === "correction-record.json") {
        expect(Object.keys(record).sort()).toEqual(["heard", "language", "saved"]);
        return;
      }
      if (file === "corrections-response.json") {
        expect(Object.keys(record)).toEqual(["corrections"]);
        for (const c of record.corrections as Record<string, unknown>[]) {
          expect(Object.keys(c).sort()).toEqual(["heard", "language", "saved"]);
        }
        return;
      }
      if (file === "command-request.json") {
        expect(Object.keys(record).sort()).toEqual([
          "audio",
          "corrections",
          "dictionary",
          "language",
          "listName",
          "lists",
        ]);
        return;
      }
      if (file === "command-response.json") {
        expect(Object.keys(record).sort()).toEqual(["actions", "heard"]);
        for (const action of record.actions as Record<string, unknown>[]) {
          expect(action.type).toBe("add");
          expect(
            Object.keys(action)
              .filter((k) => k !== "list")
              .sort(),
          ).toEqual(["text", "type"]);
        }
        return;
      }
      if (file.startsWith("cleanup-request")) {
        const keys = Object.keys(record).filter((k) => k !== "field" && k !== "audio");
        expect(keys.sort()).toEqual([
          "corrections",
          "dictionary",
          "guesses",
          "language",
          "listName",
        ]);
        expect(["en", "af"]).toContain(record.language);
      } else {
        expect(
          Object.keys(record)
            .filter((k) => k !== "heard")
            .sort(),
        ).toEqual(["outcome", "text"]);
        expect(["matched", "cleaned", "rejected"]).toContain(record.outcome);
      }
    });
  }
});

describe("auth fixtures have their declared shape", () => {
  it("has a fixture", () => {
    expect(authFixtures.length).toBeGreaterThan(0);
  });

  // One shape per file, named by hand for the same reason the message-type
  // list below is: a new fixture with no shape check fails here rather than
  // passing on a round trip alone.
  const shapes: Record<string, (parsed: unknown) => void> = {
    "ws-ticket-response.json": (parsed) => {
      const response = parsed as WsTicketResponse;
      expect(Object.keys(response).sort()).toEqual(["expiresIn", "ticket"]);
      expect(typeof response.ticket).toBe("string");
      expect(typeof response.expiresIn).toBe("number");
    },
    "memberships-response.json": (parsed) => {
      const response = parsed as MembershipsResponse;
      expect(response.memberships.length).toBeGreaterThan(0);
      for (const membership of response.memberships) {
        expect(Object.keys(membership).sort()).toEqual([
          "listId",
          "maxSeq",
          "memberCount",
          "notify",
          "position",
          "role",
        ]);
        expectNotifyEvents(membership.notify);
      }
      // Both ends of the choice: somebody who has opted in, and the default.
      expect(response.memberships.some((m) => m.notify.length > 0)).toBe(true);
      expect(response.memberships.some((m) => m.notify.length === 0)).toBe(true);
    },
    "set-list-notify-request.json": (parsed) => {
      const request = parsed as SetListNotifyRequest;
      expect(Object.keys(request).sort()).toEqual(["events", "listId"]);
      expect(typeof request.listId).toBe("string");
      expectNotifyEvents(request.events);
    },
    // ADR 0019. The request for an email names what it is for...
    "request-magic-link-set-password.json": (parsed) => {
      const request = parsed as RequestMagicLinkRequest;
      expect(Object.keys(request).sort()).toEqual(["email", "purpose"]);
      expect(MAGIC_LINK_PURPOSES).toContain(request.purpose);
      expect(request.purpose).toBe("set-password");
    },
    // ...and redeeming its code may carry the password being chosen.
    "verify-magic-code-with-password.json": (parsed) => {
      const request = parsed as VerifyMagicCodeRequest;
      expect(Object.keys(request).sort()).toEqual(["code", "deviceId", "email", "password"]);
      expect(request.code).toHaveLength(MAGIC_CODE_LENGTH);
      expectChosenPassword(request.password);
    },
    "set-password-request.json": (parsed) => {
      const request = parsed as SetPasswordRequest;
      expect(Object.keys(request).sort()).toEqual(["currentPassword", "password"]);
      expectChosenPassword(request.password);
      expect(typeof request.currentPassword).toBe("string");
    },
    "password-status-response.json": (parsed) => {
      const response = parsed as PasswordStatusResponse;
      // The whole key set: nothing about the account but this one fact.
      expect(Object.keys(response)).toEqual(["hasPassword"]);
      expect(typeof response.hasPassword).toBe("boolean");
    },
  };

  for (const { file, parsed } of authFixtures) {
    it(file, () => {
      expect(isRecord(parsed)).toBe(true);
      const shape = shapes[file];
      expect(shape).toBeDefined();
      shape?.(parsed);
    });
  }
});

function expectChosenPassword(password: unknown): void {
  expect(typeof password).toBe("string");
  const length = (password as string).length;
  expect(length).toBeGreaterThanOrEqual(MIN_PASSWORD_LENGTH);
  expect(length).toBeLessThanOrEqual(MAX_PASSWORD_LENGTH);
}

function expectNotifyEvents(events: unknown): void {
  expect(Array.isArray(events)).toBe(true);
  const list = events as unknown[];
  for (const event of list) expect(NOTIFY_EVENTS).toContain(event);
  expect(new Set(list).size).toBe(list.length);
}

describe("changelog fixtures have the ChangeEnvelope shape", () => {
  for (const { file, parsed } of changeFixtures) {
    it(file, () => {
      expect(isRecord(parsed)).toBe(true);
      // Shape asserted field by field above; the cast only names what the
      // assertions have already established.
      const change = parsed as ChangeEnvelope;
      expect(typeof change.seq).toBe("number");
      expect(typeof change.listId).toBe("string");
      expect(typeof change.idempotencyKey).toBe("string");
      expect(typeof change.deviceId).toBe("string");
      expect(typeof change.serverTimestamp).toBe("string");
      // Present on every envelope, null only for a change older than the field.
      expect("authorUserId" in change).toBe(true);
      expect(change.authorUserId === null || typeof change.authorUserId === "string").toBe(true);
      expect(["task", "list"]).toContain(change.entityType);
      expect(isRecord(change.entity)).toBe(true);

      // The discriminator must actually match the payload it claims to
      // describe — a fixture that lies here would let a client sniff the
      // shape and get away with it.
      if (change.entityType === "task") {
        expect(change.entity.listId).toBe(change.listId);
        expect(typeof change.entity.done).toBe("boolean");
        expect(typeof change.entity.position).toBe("string");
      } else {
        expect(change.entity.id).toBe(change.listId);
        expect("backgroundPhotoUrl" in change.entity).toBe(true);
        // Always sent, even for a change stored before the field existed (ADR 0014).
        expect(typeof change.entity.archived).toBe("boolean");
      }

      expect(change.entity.title.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
      expect(new Date(change.serverTimestamp).toISOString()).toBe(change.serverTimestamp);
    });
  }
});

describe("message fixtures cover every wire message type (F4)", () => {
  const types = new Set(
    messageFixtures.map((f) => (isRecord(f.parsed) ? f.parsed["type"] : undefined)),
  );

  // Every member of ClientMessage | ServerMessage. Listed by hand: the point
  // is to fail when someone adds a message type and forgets the fixture, and
  // a list derived from the code under test could not do that.
  const required: Array<ClientMessage["type"] | ServerMessage["type"]> = [
    "hello",
    "hello-ok",
    "hello-error",
    "mutate",
    "catch-up",
    "catch-up-response",
    "change",
    "ack",
    "error",
  ];

  for (const type of required) {
    it(`has a fixture for "${type}"`, () => {
      expect(types).toContain(type);
    });
  }
});

describe("message fixtures carry the current protocol version", () => {
  for (const { file, parsed } of messageFixtures) {
    it(file, () => {
      expect(isRecord(parsed)).toBe(true);
      const message = parsed as Record<string, unknown>;
      expect(typeof message["type"]).toBe("string");
      if ("protocolVersion" in message) {
        expect(message["protocolVersion"]).toBe(PROTOCOL_VERSION);
      }
    });
  }
});

describe("edge cases required by F4 are present", () => {
  const names = changeFixtures.map((f) => f.file);

  it("includes a tombstoned task", () => {
    expect(names).toContain("task-tombstoned.json");
  });

  it("includes a unicode title", () => {
    expect(names).toContain("task-unicode-title.json");
  });

  it("includes a maximum-length title that is exactly at the bound", () => {
    const maxTitle = changeFixtures.find((f) => f.file === "task-max-length-title.json");
    expect(maxTitle).toBeDefined();
    const change = maxTitle?.parsed as ChangeEnvelope;
    expect(change.entity.title.length).toBe(MAX_TITLE_LENGTH);
  });

  it("includes a conflicting update pair that ties on server timestamp", () => {
    const a = changeFixtures.find((f) => f.file === "task-conflicting-update-a.json")
      ?.parsed as ChangeEnvelope;
    const b = changeFixtures.find((f) => f.file === "task-conflicting-update-b.json")
      ?.parsed as ChangeEnvelope;
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    // Same entity, same server timestamp, different device — this is the pair
    // that exists purely to pin down the F5.4 device-id tiebreak.
    expect(a.entity.id).toBe(b.entity.id);
    expect(a.serverTimestamp).toBe(b.serverTimestamp);
    expect(a.deviceId).not.toBe(b.deviceId);
    expect(b.deviceId > a.deviceId).toBe(true);
  });

  it("includes an archived list, and a restore that sends false rather than null", () => {
    const archived = changeFixtures.find((f) => f.file === "list-archived.json")
      ?.parsed as ChangeEnvelope;
    expect(archived.entityType).toBe("list");
    expect(archived.entityType === "list" && archived.entity.archived).toBe(true);

    // ADR 0014: restoring must be a value, because Android never sends an
    // explicit null in a patch.
    const restore = messageFixtures.find((f) => f.file === "mutate-list-restore.json")
      ?.parsed as Mutation;
    expect(restore.entityType).toBe("list");
    expect(restore.patch).toEqual({ archived: false });
  });

  it("includes an empty collection", () => {
    const empty = messageFixtures.find((f) => f.file === "catch-up-response-empty.json")
      ?.parsed as { changes: unknown[]; maxSeq: number };
    expect(empty).toBeDefined();
    expect(empty.changes).toEqual([]);
    expect(empty.maxSeq).toBe(0);
  });
});

describe("position fixtures (F5.5)", () => {
  // Shared contract between the TypeScript implementation in
  // server/src/domain/position.ts and the Kotlin one that will mirror it.
  // Checked here too so editing the file fails a build even without the server.
  const positions = JSON.parse(readFileSync(join(fixturesDir, "positions.json"), "utf-8")) as {
    between: Array<{ why: string; before: string | null; after: string | null; expected: string }>;
    ordering: { keys: string[] };
    invalid: { keys: string[] };
  };

  it("every vector states what it is for", () => {
    expect(positions.between.length).toBeGreaterThan(0);
    for (const vector of positions.between) {
      expect(typeof vector.why).toBe("string");
      expect(vector.why.length).toBeGreaterThan(0);
      expect(typeof vector.expected).toBe("string");
    }
  });

  it("every expected key lands strictly between its neighbours", () => {
    for (const { before, after, expected } of positions.between) {
      if (before !== null) expect(expected > before).toBe(true);
      if (after !== null) expect(expected < after).toBe(true);
    }
  });

  it("the ordering keys are sorted by plain byte comparison", () => {
    // Not localeCompare — that would put "a" before "B" and silently reorder
    // the list on a client that used it.
    expect([...positions.ordering.keys].sort()).toEqual(positions.ordering.keys);
  });

  it("no expected key exceeds the protocol bound", () => {
    for (const { expected } of positions.between) {
      expect(expected.length).toBeLessThanOrEqual(MAX_POSITION_LENGTH);
    }
  });

  it("has invalid keys to reject", () => {
    expect(positions.invalid.keys.length).toBeGreaterThan(0);
  });
});
