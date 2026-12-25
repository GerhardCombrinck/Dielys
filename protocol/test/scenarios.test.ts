import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Scenario, ScenarioStep } from "../src/scenario.js";

/**
 * Every scenario in `fixtures/scenarios/` is checked here for shape, so a
 * misspelt step fails this build rather than being quietly skipped by a
 * client's runner. Whether a client passes a scenario is that client's test
 * (`web/src/data/scenarios.test.ts`, Android's `SharedScenariosTest`).
 */

const dir = join(import.meta.dirname, "..", "fixtures", "scenarios");
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));

const ACTIONS: Record<string, string[]> = {
  createList: ["as", "title"],
  renameList: ["list", "title"],
  addTask: ["as", "list", "title"],
  renameTask: ["task", "title"],
  setDone: ["task", "done"],
  setStarred: ["task", "starred"],
  deleteTask: ["task"],
};
const SERVER_MODES = [
  "offline",
  "online",
  "loseNextResponse",
  "rejectNextMutation",
  "sessionExpired",
];
const SYNC_OUTCOMES = ["success", "retry", "session-expired"];
const APPLY_OUTCOMES = ["applied", "already-applied", "gap"];
const EXPECT_KEYS = ["lists", "tasks", "pending", "stuck", "cursor", "server"];
const SERVER_EXPECT_KEYS = ["changes", "mutationsReceived", "distinctKeys"];

/** Walks one scenario the way a runner would, tracking which aliases exist. */
function problems(scenario: Scenario): string[] {
  const found: string[] = [];
  const lists = new Set<string>();
  const tasks = new Set<string>();
  const needList = (alias: unknown, at: number) => {
    if (typeof alias !== "string" || !lists.has(alias))
      found.push(`step ${at}: no list "${alias}"`);
  };
  const needTask = (alias: unknown, at: number) => {
    if (typeof alias !== "string" || !tasks.has(alias))
      found.push(`step ${at}: no task "${alias}"`);
  };

  for (const [index, raw] of scenario.steps.entries() as Iterable<[number, ScenarioStep]>) {
    const at = index + 1;
    const step = raw as unknown as Record<string, unknown>;
    if ("do" in step) {
      const fields = ACTIONS[step.do as string];
      if (fields === undefined) {
        found.push(`step ${at}: unknown action "${step.do}"`);
        continue;
      }
      for (const field of fields) {
        if (step[field] === undefined) found.push(`step ${at}: ${step.do} needs "${field}"`);
      }
      const allowed = ["do", ...fields, ...(step.do === "addTask" ? ["top"] : [])];
      for (const key of Object.keys(step)) {
        if (!allowed.includes(key)) found.push(`step ${at}: ${step.do} has no "${key}"`);
      }
      if (step.do === "createList") lists.add(step.as as string);
      else if (step.do === "addTask") {
        needList(step.list, at);
        tasks.add(step.as as string);
      } else if ("list" in step) needList(step.list, at);
      else needTask(step.task, at);
    } else if ("server" in step) {
      if (step.server === "pageSize") {
        if (!Number.isInteger(step.size) || (step.size as number) < 1) {
          found.push(`step ${at}: pageSize needs a whole "size" of 1 or more`);
        }
      } else if (!SERVER_MODES.includes(step.server as string)) {
        found.push(`step ${at}: unknown server mode "${step.server}"`);
      }
    } else if ("theirs" in step) {
      needList(step.list, at);
      if (typeof step.patch !== "object" || step.patch === null) {
        found.push(`step ${at}: theirs needs a patch`);
      }
      if (step.theirs === "task") {
        const patch = (step.patch ?? {}) as Record<string, unknown>;
        const isNew = !tasks.has(step.task as string);
        if (isNew && (patch.title === undefined || patch.position === undefined)) {
          found.push(`step ${at}: a new task's patch needs a title and a position`);
        }
        tasks.add(step.task as string);
      } else if (step.theirs !== "list") {
        found.push(`step ${at}: theirs is "task" or "list"`);
      }
    } else if ("sync" in step) {
      if (!SYNC_OUTCOMES.includes(step.sync as string)) {
        found.push(`step ${at}: unknown sync outcome "${step.sync}"`);
      }
    } else if ("restart" in step) {
      if (step.restart !== true) found.push(`step ${at}: restart is true`);
    } else if ("deliver" in step) {
      needList(step.list, at);
      if (!Number.isInteger(step.deliver)) found.push(`step ${at}: deliver is a seq`);
      if (!APPLY_OUTCOMES.includes(step.outcome as string)) {
        found.push(`step ${at}: unknown apply outcome "${step.outcome}"`);
      }
    } else if ("expect" in step) {
      const expected = step.expect as Record<string, unknown>;
      for (const key of Object.keys(expected)) {
        if (!EXPECT_KEYS.includes(key)) found.push(`step ${at}: expect has no "${key}"`);
      }
      for (const alias of Object.keys((expected.tasks ?? {}) as object)) needList(alias, at);
      for (const alias of Object.keys((expected.cursor ?? {}) as object)) needList(alias, at);
      const server = (expected.server ?? {}) as Record<string, unknown>;
      for (const key of Object.keys(server)) {
        if (!SERVER_EXPECT_KEYS.includes(key)) found.push(`step ${at}: server has no "${key}"`);
      }
      for (const alias of Object.keys((server.changes ?? {}) as object)) needList(alias, at);
    } else {
      found.push(`step ${at}: not a step: ${JSON.stringify(step)}`);
    }
  }
  return found;
}

describe("client scenarios (ADR 0022)", () => {
  it("there are scenarios to run", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    it(`${file} is well formed`, () => {
      const scenario = JSON.parse(readFileSync(join(dir, file), "utf-8")) as Scenario;
      expect(scenario.name.length).toBeGreaterThan(0);
      expect(scenario.rules.length).toBeGreaterThan(0);
      for (const rule of scenario.rules) expect(rule).toMatch(/^[A-N]\d+(\.\d+)?$/);
      expect(scenario.steps.length).toBeGreaterThan(0);
      expect(problems(scenario)).toEqual([]);
      // A scenario that asserts nothing proves nothing.
      expect(scenario.steps.some((step) => "expect" in step || "deliver" in step)).toBe(true);
    });
  }

  it("a misspelt step is caught", () => {
    const broken = {
      name: "broken",
      rules: ["H3.1"],
      steps: [
        { do: "createList", as: "a", title: "A" },
        { do: "addTask", as: "t", list: "b", title: "T" },
        { do: "tickTask", task: "t" },
        { server: "on-line" },
        { expect: { pendng: 1 } },
      ],
    } as unknown as Scenario;
    expect(problems(broken)).toEqual([
      'step 2: no list "b"',
      'step 3: unknown action "tickTask"',
      'step 4: unknown server mode "on-line"',
      'step 5: expect has no "pendng"',
    ]);
  });
});
