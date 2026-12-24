import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@dielys/protocol";
import { describe, expect, it } from "vitest";
import { PASSWORD_LENGTH, passwordProblem } from "./password.js";

describe("passwordProblem", () => {
  it("accepts a password exactly at the minimum, and refuses one below it", () => {
    expect(passwordProblem("a".repeat(MIN_PASSWORD_LENGTH))).toBeNull();
    expect(passwordProblem("a".repeat(MIN_PASSWORD_LENGTH - 1))).toBe("too-short");
    expect(passwordProblem("")).toBe("too-short");
  });

  it("accepts a password exactly at the maximum, and refuses one above it", () => {
    expect(passwordProblem("a".repeat(MAX_PASSWORD_LENGTH))).toBeNull();
    expect(passwordProblem("a".repeat(MAX_PASSWORD_LENGTH + 1))).toBe("too-long");
  });

  it("does not trim: spaces are part of a passphrase, as they are on the server", () => {
    expect(passwordProblem(" ".repeat(MIN_PASSWORD_LENGTH))).toBeNull();
    expect(passwordProblem("correct horse battery staple")).toBeNull();
  });

  it("names the same minimum in its messages as it enforces", () => {
    expect(PASSWORD_LENGTH.n).toBe(MIN_PASSWORD_LENGTH);
  });
});
