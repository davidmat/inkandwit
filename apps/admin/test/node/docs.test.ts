/** What the portal says that another file decides. */
import { readFile } from "node:fs/promises";
import { SCHEDULE_MS } from "@library/schema";
import { expect, it } from "vitest";
import { ACTIONS } from "../../src/audit";

it("names every action of the audit log in the docs' table, and no other", async () => {
  const docs = await readFile(new URL("../../../../docs/admin-portal.md", import.meta.url), "utf8");
  const table = docs.split("| Action | Written when |")[1]?.split("\n\n")[0] ?? "";
  const named = table
    .split("\n")
    .flatMap((row) => [...(row.split("|")[1] ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]));
  expect(named.sort()).toEqual(Object.keys(ACTIONS).sort());
});

it("says the schedule's next turn by the cron trigger's own times (#764)", async () => {
  const config = await readFile(new URL("../../../api/wrangler.jsonc", import.meta.url), "utf8");
  const crons = [...config.matchAll(/"crons": \[([^\]]*)\]/g)].map((m) => m[1]);
  expect(new Set(crons)).toEqual(new Set([`"*/${SCHEDULE_MS / 60_000} * * * *"`]));
});
