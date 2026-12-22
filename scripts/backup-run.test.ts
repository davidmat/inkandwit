import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { run, startOf } from "./backup-run.ts";
import type { Api } from "./provision.ts";

const member = "0b2f6b52-3b0c-4f0e-9d2e-0d9f3f1c2a11";

describe("what may be started", () => {
  it("is a backup or a test, without more", () => {
    expect(startOf({ environment: "staging", what: "backup" })).toEqual({
      workflow: "library-backup-staging",
      params: {},
    });
    expect(startOf({ environment: "production", what: "test", backup: "2026-12-22" })).toEqual({
      workflow: "library-restore-production",
      params: { kind: "test", backup: "2026-12-22" },
    });
  });

  it("is a restore only with the words that name where", () => {
    const asked = { environment: "production", what: "member", member, replace: "true" };
    expect(() => startOf(asked)).toThrow("restore production");
    expect(() => startOf({ ...asked, confirm: "restore staging" })).toThrow("restore production");
    // The secret with the id may still be that of the time before.
    for (const confirm of ["restore production", "restore production 0000"])
      expect(() => startOf({ ...asked, confirm })).toThrow("last four characters");
    expect(startOf({ ...asked, confirm: "restore production 2a11" }).params).toEqual({
      kind: "member",
      member,
      replace: true,
    });
    for (const what of ["files", "database"])
      expect(() => startOf({ environment: "staging", what })).toThrow("restore staging");
  });

  it("is nothing half said", () => {
    const confirm = "restore staging";
    const environment = "staging";
    expect(() => startOf({ what: "backup" })).toThrow("environment");
    expect(() => startOf({ environment, what: "all" })).toThrow("no");
    expect(() => startOf({ environment, what: "member", confirm })).toThrow("id");
    expect(() => startOf({ environment, what: "member", confirm, member: "a@b.c" })).toThrow("id");
    expect(() => startOf({ environment, what: "files", confirm, replace: true })).toThrow("Only");
    expect(() => startOf({ environment, what: "files", confirm, deleted: true })).toThrow("Only");
    expect(startOf({ environment, what: "database", confirm, deleted: true }).params).toEqual({
      kind: "database",
      deleted: true,
    });
  });
});

describe("a run", () => {
  const answers = (...instances: unknown[]): Api => {
    let n = 0;
    return async (method) =>
      method === "POST"
        ? { status: 200, result: { id: "run-1" } }
        : { status: 200, result: instances[Math.min(n++, instances.length - 1)] };
  };
  const start = startOf({ environment: "staging", what: "test" });
  const now = async () => {};

  it("waits for its end and says the counts", async () => {
    const api = answers({ status: "running" }, { status: "complete", output: { rows: 3 } });
    expect(await run(api, start, () => {}, now)).toBe("rows 3");
  });

  it("fails with the reason", async () => {
    const api = answers({ status: "errored", error: { message: "a part is missing" } });
    await expect(run(api, start, () => {}, now)).rejects.toThrow("a part is missing");
    await expect(run(answers({ status: "running" }), start, () => {}, now, 2)).rejects.toThrow(
      "still running",
    );
  });
});

it("the workflow prints no account's id: it hands no input to a step", () => {
  const text = readFileSync(new URL("../.github/workflows/backups.yml", import.meta.url), "utf8");
  const used = [...text.matchAll(/inputs\.(\w+)/g)].map((m) => m[1]);
  expect(new Set(used)).toEqual(new Set(["environment", "what"]));
});
