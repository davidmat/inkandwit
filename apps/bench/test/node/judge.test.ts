import { Models, type Runner } from "@library/ai";
import { describe, expect, it } from "vitest";
import { buildPlanted } from "../../scripts/datasets";
import { Meter } from "../../src/candidate";
import { askJudge } from "../../src/execute";
import { RUBRICS } from "../../src/judge";
import { BASE, say } from "./fixtures";

const marks = (mark: number) =>
  JSON.stringify({
    marks: Object.fromEntries(Object.keys(RUBRICS.agent.criteria).map((k) => [k, mark])),
    reason: "Because.",
  });
/** As `judgeModels` makes it: no other model stands in for a judge. */
const ALONE = { ...BASE, summarise: { model: "c/judge" } };
const down = Object.assign(new Error("Service unavailable"), { status: 503 });

const ask = (runner: Runner, waits: number[] = []) =>
  askJudge(new Models(ALONE, runner, new Meter()), "agent", "ref", "reply", async (ms) => {
    waits.push(ms);
  });

describe("asking the judge (#1048)", () => {
  it("is done again after an outage, each time a little later", async () => {
    let calls = 0;
    const waits: number[] = [];
    const verdict = await ask(async () => {
      // `Models` itself tries a call twice, so the judge's first two tries are four calls.
      if (++calls <= 4) throw down;
      return say(marks(2));
    }, waits);
    expect(verdict.score).toBe(0.5);
    expect(waits).toEqual([2_000, 4_000]);
  });

  it("is given up when the outage lasts", async () => {
    await expect(
      ask(async () => {
        throw down;
      }),
    ).rejects.toThrow();
  });

  it("is done once more when the verdict cannot be read", async () => {
    const replies = ["I would say it is good.", marks(4)];
    expect((await ask(async () => say(replies.shift() ?? ""))).score).toBe(1);
    await expect(ask(async () => say("No JSON here."))).rejects.toThrow();
  });
});

describe("the planted pairs (#1050)", () => {
  const set = buildPlanted();

  it("are six for each judged workload, each the same answer twice with one fault", () => {
    for (const workload of Object.keys(RUBRICS)) {
      const pairs = set.pairs.filter((p) => p.workload === workload);
      expect(pairs, workload).toHaveLength(6);
      for (const p of pairs) {
        expect(p.fair, p.id).not.toBe(p.faulty);
        expect(p.reference.length, p.id).toBeGreaterThan(20);
      }
    }
    expect(new Set(set.pairs.map((p) => p.id)).size).toBe(set.pairs.length);
    expect(set.version).toMatch(/^[0-9a-f]{12}$/);
  });
});
