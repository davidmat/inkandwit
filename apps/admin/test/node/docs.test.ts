/** The audit log's actions: docs/admin-portal.md says when each one is written (#743). */
import { readFile } from "node:fs/promises";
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
