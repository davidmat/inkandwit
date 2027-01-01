/**
 * The demo API held to the contract (#968). The harness draws the screens from it and the browser
 * tests serve it as the API, so an answer of a shape the API never gives shows a page that cannot
 * be, and a read it has no answer for is a page no test can open.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONTRACT } from "@library/schema/contract";
import { describe, expect, it } from "vitest";
import { demoApi } from "../screens/demo-api";
import { REFUSALS } from "../screens/state";
import { ALIASES, demoAnswer } from "../screens/wire";

/** Ids of the demo data, one of which each read with a parameter knows. */
const IDS = ["a1", "v1", "p1", "pg1", "c1", "dr1", "en1", "src2", "k1", "h1", "m1", "rp1", "t1"];

/** Reads whose answer is not JSON, or is a stream. */
const NOT_JSON = new Set(["getFile", "chatStream", "exportSources"]);

const root = join(import.meta.dirname, "..");
const sources = readdirSync(join(root, "src/api"))
  .filter((file) => file.endsWith(".ts") && !file.includes(".test."))
  .map((file) => readFileSync(join(root, "src/api", file), "utf8"))
  .join("\n");

/** The reads the app makes, by the contract. */
const reads = CONTRACT.filter(
  (op) =>
    op.method === "get" && !NOT_JSON.has(op.id) && sources.includes(`client.GET("${op.path}"`),
);

describe("the demo API", () => {
  it("is asked for the reads the app makes", () => {
    expect(reads.length).toBeGreaterThan(35);
  });

  it.each(reads.map((op) => [op.path, op] as const))(
    "answers %s as the API does",
    async (_, op) => {
      const answer = demoAnswer(demoApi, op.id);
      expect(answer, `no answer for ${op.id}: add it to the demo API or to ALIASES`).not.toBeNull();
      const params = (op.path.match(/\{[^}]+\}/g) ?? []).length;
      let value: unknown;
      let knows = false;
      for (const id of params ? IDS : [""]) {
        try {
          value = await answer?.(...Array<string>(params).fill(id), {});
          knows = true;
          break;
        } catch {
          // Another kind of thing's id.
        }
      }
      expect(knows, `${op.id} knows none of the ids`).toBe(true);
      const schema = op.response as { safeParse?(value: unknown): { error?: { issues: unknown } } };
      // As it travels: JSON leaves out what is undefined.
      const wire = JSON.parse(JSON.stringify(value)) as unknown;
      expect(schema.safeParse?.(wire).error?.issues).toBeUndefined();
    },
  );

  it("names only operations of the contract", () => {
    const known = new Set<string>(CONTRACT.map((op) => op.id));
    expect(Object.keys(ALIASES).filter((id) => !known.has(id))).toEqual([]);
  });

  it("refuses in the API's own words", () => {
    const api = (file: string) =>
      readFileSync(join(root, "../api/src", file), "utf8").replace(/\s+/g, " ");
    expect(api("fair-use.ts")).toContain(`DAY_FULL = "${REFUSALS.day.message}"`);
    expect(api("storage.ts")).toContain(`NO_ROOM = "${REFUSALS.room.message}"`);
    expect(api("store/moving.ts")).toContain(`MOVING = "${REFUSALS.moving.message}"`);
  });
});
