import { describe, expect, it } from "vitest";
import type { Dataset } from "../../src/cases";
import {
  candidatesFor,
  defaultSetting,
  fallbackFor,
  parsePick,
  parseTyped,
  typedSetting,
  withCascade,
  withOptions,
} from "../../src/plan";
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

describe("a model tried in more ways than one (#984)", () => {
  const model = "anthropic/sample";
  const setting = { kind: "chat" as const, model, price: { input: 1, output: 5 } };

  it("reads a level after a model's price or its name, and refuses another word", () => {
    expect(parseTyped("provider/model 0.5 3 effort=low").models[0]).toEqual({
      model: "provider/model",
      price: { input: 0.5, output: 3 },
      effort: "low",
    });
    expect(parseTyped("provider/model 0.5 effort=huge").errors).toHaveLength(1);
    expect(parseTyped("provider/model 0.5 3 quickly").errors).toHaveLength(1);
    expect(parsePick("provider/model effort=high")).toEqual({
      model: "provider/model",
      options: { effort: "high" },
    });
    expect(parsePick("provider/model quickly").options).toBeNull();
  });

  it("is a candidate of its own at each level, named for it", () => {
    const current = { ...setting, effort: "medium" as const, fallback: "@cf/test/fallback" };
    const at = (effort?: "low" | "medium") => {
      const tried = withOptions(setting, effort ? { effort } : {}, current);
      if (typeof tried === "string") throw new Error(tried);
      return tried;
    };
    // The model in use without a level, or at its own, is the one in use: not paid for twice.
    expect(
      candidatesFor("summarise", current, [at(), at("medium"), at("low")]).map((c) => c.key),
    ).toEqual([`${model} (medium)`, `${model} (low)`]);
  });

  it("takes a level only where the model knows one", () => {
    expect(withOptions({ ...setting, model: "@cf/a/b" }, { effort: "low" }, setting)).toMatch(
      /takes no level/,
    );
    expect(withOptions(setting, { asQuery: true }, setting)).toMatch(/cannot be told/);
  });

  it("is tried through the cascade as a second candidate that is never the one in use", () => {
    const twins = withCascade(candidatesFor("relate", setting, []));
    expect(twins.map((c) => [c.key, c.baseline, c.cascade ?? false])).toEqual([
      [model, true, false],
      [`${model} · cascade`, false, true],
    ]);
  });
});

describe("what Make default writes (#1053)", () => {
  const current = {
    kind: "chat" as const,
    model: "a/in-use",
    fallback: "b/fallback",
    price: { input: 1, output: 5 },
  };
  const candidate = { kind: "chat" as const, model: "c/new", price: { input: 2, output: 6 } };

  it("keeps the fallback in use, unless it is dropped or is the candidate itself", () => {
    const write = (c: typeof candidate, keepFallback: boolean) =>
      defaultSetting(c, current, { keepFallback, minSimilarity: null });
    expect(write(candidate, true)).toEqual({ ...candidate, fallback: "b/fallback" });
    expect(write(candidate, false)).toEqual(candidate);
    expect(write({ ...candidate, model: "b/fallback" }, true)).not.toHaveProperty("fallback");
    expect(fallbackFor({ ...candidate, model: "b/fallback" }, current)).toBeNull();
  });

  it("gives an embedding model its own cut-off, and a typed one nobody else's", () => {
    const inUse = {
      kind: "embedding" as const,
      model: "a/in-use",
      protocol: "workers-ai" as const,
      dimensions: 3,
      minSimilarity: 0.3,
      queryInstruction: "Find it",
      price: { input: 1, output: 0 },
    };
    const typed = typedSetting(inUse, "c/new", { input: 2, output: 0 });
    expect(typed).toMatchObject({ dimensions: 3, minSimilarity: 0.5 });
    expect(typed).not.toHaveProperty("queryInstruction");
    expect(defaultSetting(typed, inUse, { keepFallback: true, minSimilarity: 0.42 })).toMatchObject(
      { model: "c/new", minSimilarity: 0.42 },
    );
    // Results of searches say nothing of how near two kept texts are (decision 1980).
    expect(defaultSetting(inUse, inUse, { keepFallback: true, minSimilarity: 0.21 })).toMatchObject(
      { minSimilarity: 0.3, queryMinSimilarity: 0.21 },
    );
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
      planted: async () => ({ version: "p1", pairs: [] }),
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
