import { describe, expect, it } from "vitest";
import type { Dataset } from "../../src/cases";
import { parseTyped } from "../../src/plan";
import { documentsCost, highestCost } from "../../src/reserve";
import { planRun } from "../../src/start";
import { BASE } from "./fixtures";

describe("typed-in models", () => {
  it("reads one model and price a line, and takes a request without any", () => {
    expect(parseTyped("provider/model 0.5 3")).toEqual({
      models: [{ model: "provider/model", price: { input: 0.5, output: 3 } }],
      errors: [],
    });
    // A run started from Actions may leave `typed` out (it failed the plan step on 09/12).
    expect(parseTyped(undefined)).toEqual({ models: [], errors: [] });
  });
});

describe("a run's estimate (#280)", () => {
  it("adds embedding the documents once per embed candidate, before its cases", async () => {
    const shared = {
      documents: Array.from({ length: 30 }, (_, n) => ({
        id: `d${n}`,
        text: `Document ${n} `.repeat(200),
      })),
    };
    const dataset: Dataset<"embed"> = {
      workload: "embed",
      version: "v1",
      description: "embed",
      shared,
      cases: Array.from({ length: 20 }, (_, n) => ({
        id: `q${n}`,
        text: `Query ${n}`,
        relevant: [`d${n}`],
      })),
    };
    const bench = {
      judge: { model: "judge", price: { input: 1, output: 1 } },
      voices: {
        en: { model: "tts", speaker: "a" },
        es: { model: "tts", speaker: "b" },
        price: 1,
      },
      budget: { monthEur: 100, runEur: 10 },
      parallel: 2,
    };
    const planned = await planRun({
      request: {
        workloads: { embed: { models: [], typed: "test/embedder-two 3 0" } },
        budgetEur: 5,
        judged: false,
      },
      base: BASE,
      catalogue: [],
      bench,
      dataset: (async () => dataset) as never,
      monthLeft: 100_000_000,
    });
    expect(planned.errors).toEqual([]);
    const candidates = planned.plan.workloads.embed ?? [];
    expect(candidates).toHaveLength(2);
    let cases = 0;
    let documents = 0;
    for (const candidate of candidates) {
      documents += documentsCost(shared, BASE, candidate.setting);
      for (const item of dataset.cases)
        cases += highestCost({
          workload: "embed",
          case: item,
          shared,
          base: BASE,
          setting: candidate.setting,
          bench,
          judged: false,
        });
    }
    expect(documents).toBeGreaterThan(0);
    expect(planned.estimate).toEqual([
      { workload: "embed", candidates: 2, cases: 20, highest: cases + documents },
    ]);
  });
});
