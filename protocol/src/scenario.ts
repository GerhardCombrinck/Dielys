/**
 * Client scenarios (ADR 0022): what a client must do when the network is not
 * there, lies, or answers late, written once and run by every client.
 *
 * Nothing in this file goes over the wire. It is in `protocol/` because it is
 * the other half of the same contract: `types.ts` says what a message looks
 * like, and a scenario says what a client that receives it, or fails to, must
 * end up holding. `fixtures/scenarios/*.json` are the scenarios; each client
 * has a runner that plays one against its own replica, outbox and sync engine,
 * with only the server faked. See `PROTOCOL.md`, "Client scenarios".
 *
 * A step names a list or a task by an alias the scenario chose (`"milk"`), never
 * by an id: ids are minted by the client under test (F5.1).
 */

import type { ListPatch, TaskPatch } from "./types.js";

/** What the person does on the device under test. Each is one local commit (F5.7). */
export type ScenarioAction =
  | { do: "createList"; as: string; title: string }
  | { do: "renameList"; list: string; title: string }
  /** `top` puts it above every other task; left out, it goes to the bottom. */
  | { do: "addTask"; as: string; list: string; title: string; top?: boolean }
  | { do: "renameTask"; task: string; title: string }
  | { do: "setDone"; task: string; done: boolean }
  | { do: "setStarred"; task: string; starred: boolean }
  | { do: "deleteTask"; task: string };

/**
 * How the fake server behaves from here on.
 *
 * - `offline`: no call gets an answer, until `online`.
 * - `loseNextResponse`: the next mutation is applied and its answer is lost.
 * - `rejectNextMutation`: the next mutation is refused with a 400.
 * - `sessionExpired`: every call is refused with a 401.
 */
export type ScenarioServerMode =
  | "offline"
  | "online"
  | "loseNextResponse"
  | "rejectNextMutation"
  | "sessionExpired";

/** What `sync` must report. */
export type ScenarioSyncOutcome = "success" | "retry" | "session-expired";

/** What applying one change must report (F5.6, F5.2). */
export type ScenarioApplyOutcome = "applied" | "already-applied" | "gap";

/** A task as the device shows it. Only the fields given are compared. */
export type ScenarioTask = string | { title: string; done?: boolean; starred?: boolean };

export interface ScenarioExpectation {
  /** Titles of the lists on the device that are not deleted, in any order. */
  lists?: string[];
  /** Per list alias: its tasks that are not deleted, in position order (F5.5). */
  tasks?: Record<string, ScenarioTask[]>;
  /** Outbox rows that can still go. */
  pending?: number;
  /** Outbox rows the server refused for good. They are kept, never dropped. */
  stuck?: number;
  /** Per list alias: the last seq committed locally (F5.8). 0 before the first. */
  cursor?: Record<string, number>;
  /** What the fake server saw, which is how a duplicate shows. */
  server?: {
    /** Per list alias: how many changes its changelog holds. */
    changes?: Record<string, number>;
    /** Mutations that reached the server, resends included. */
    mutationsReceived?: number;
    /** How many different idempotency keys those carried (F5.2). */
    distinctKeys?: number;
  };
}

export type ScenarioStep =
  | ScenarioAction
  | { server: ScenarioServerMode }
  /** How many changes one catch-up answer may carry. */
  | { server: "pageSize"; size: number }
  /** Another device's edit, straight into the server's changelog. A task alias
   * not seen before is a new task, and its patch must then carry a title and a
   * position, as any create must. */
  | { theirs: "task"; list: string; task: string; patch: TaskPatch }
  | { theirs: "list"; list: string; patch: ListPatch }
  /** Run one sync and require this outcome. */
  | { sync: ScenarioSyncOutcome }
  /** The app is killed and started again: a new engine over what was stored. */
  | { restart: true }
  /** Hand the device the server's change `deliver` of `list`, as a socket
   * would, and require this outcome. */
  | { deliver: number; list: string; outcome: ScenarioApplyOutcome }
  | { expect: ScenarioExpectation };

export interface Scenario {
  /** One sentence: what must hold. */
  name: string;
  /** The rules it holds a client to, by their ids in `docs/CODE_STANDARD.md`. */
  rules: string[];
  steps: ScenarioStep[];
}
