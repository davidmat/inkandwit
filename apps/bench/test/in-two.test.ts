import { env } from "cloudflare:test";
import type { ChatMessage, Models } from "@library/ai";
import { describe, expect, it } from "vitest";
import type { SummariseCase } from "../src/cases";
import { benchConfig } from "../src/config";
import { datasetIndex, loadDataset, loadPlanted } from "../src/datasets";
import { asksAsTheApp, benchOf, type Plan, scoringVersion, versionNote } from "../src/plan";
import { scoreCase } from "../src/scoring";
import { planRun, RunRequestInput } from "../src/start";
import { BASE } from "./node/fixtures";

/**
 * A summary asked for in two calls (decision 999, #554): the first is given the item alone, so its
 * answer can be kept for every member who saves the same public page, and the second the owner's
 * context and no text of the item.
 */
const CASE: SummariseCase = {
  id: "bees",
  item: {
    url: "https://example.com/bees",
    title: "Keeping bees in a city",
    type: "article",
    text: "A hive on a roof needs water nearby. PASSAGE-OF-THE-ITEM about swarms in May.",
  },
  owner: { topics: ["OWNER-TOPIC Urban Farming"], recent: ["OWNER-HIGHLIGHT a quote they marked"] },
  expect: { language: "en", mentions: ["hive"] },
} as SummariseCase;

function models(asked: ChatMessage[][]): Models {
  return {
    async chat(_workload: string, messages: ChatMessage[]) {
      asked.push(messages);
      const system = String(messages[0]?.content);
      if (system.includes("whyItMatters") && !system.includes("keyPoints:"))
        return JSON.stringify({ whyItMatters: "You grow food in town, and this covers a hive." });
      return JSON.stringify({
        summary: "A rooftop hive needs water close by.",
        keyPoints: ["Water near the hive", "Swarms come in May", "Roofs work in cities"],
        ...(system.includes("whyItMatters")
          ? { whyItMatters: "You grow food in town, and this covers a hive." }
          : {}),
        language: "en",
        tags: ["beekeeping", "hive", "city"],
        topics: ["Urban Farming"],
      });
    },
  } as unknown as Models;
}

const context = (asked: ChatMessage[][]) => ({
  models: models(asked),
  shared: null,
  judge: null,
  media: {} as never,
});

const said = (messages: ChatMessage[] | undefined) =>
  (messages ?? []).map((m) => String(m.content)).join("\n");

describe("a summary in two calls", () => {
  it("gives the first call nothing of the owner, and the second no text of the item", async () => {
    const asked: ChatMessage[][] = [];
    const outcome = await scoreCase("summarise", CASE, context(asked));
    expect(outcome.status).toBe("ok");
    expect(asked).toHaveLength(2);
    expect(said(asked[0])).toContain("PASSAGE-OF-THE-ITEM");
    expect(said(asked[0])).not.toMatch(/OWNER-|owner/i);
    // The member's Topics say who they are, and are not put to it (decision 1843).
    expect(said(asked[1])).not.toContain("OWNER-TOPIC");
    expect(said(asked[1])).toContain("OWNER-HIGHLIGHT");
    expect(said(asked[1])).toContain("A rooftop hive needs water close by.");
    expect(said(asked[1])).not.toContain("PASSAGE-OF-THE-ITEM");
  });

  it("fails the case when the owner's line does not come", async () => {
    const asked: ChatMessage[][] = [];
    const base = models(asked);
    const broken = {
      async chat(workload: string, messages: ChatMessage[]) {
        const reply = await (
          base as unknown as { chat: (...a: unknown[]) => Promise<string> }
        ).chat(workload, messages);
        return asked.length === 2 ? "{}" : reply;
      },
    } as unknown as Models;
    const outcome = await scoreCase("summarise", CASE, { ...context([]), models: broken });
    expect(outcome.status).toBe("failed");
    // The reply that failed is there to be read, after the one that did not.
    expect(outcome.output).toContain("A rooftop hive needs water close by.");
    expect(outcome.output.trimEnd().endsWith("---\n{}")).toBe(true);
  });

  it("is judged by the judge its run names, and compared only with runs of that judge", () => {
    const request = RunRequestInput.parse({
      workloads: { summarise: {} },
      budgetEur: 1,
      judged: true,
      judge: "google/gemini-3.7-flash 0.5 3",
    });
    expect(request.judge).toBe("google/gemini-3.7-flash 0.5 3");
    const configured = { judge: { model: "openai/gpt-5.5", price: { input: 5, output: 30 } } };
    const own = { model: "google/gemini-3.7-flash", price: { input: 0.5, output: 3 } };
    expect(benchOf(configured, {})).toBe(configured);
    expect(benchOf(configured, { judge: own }).judge).toEqual(own);

    const plan = {
      workloads: {},
      base: {},
      datasets: { summarise: { version: "v7", cases: 24 } },
      judged: true,
      judgeModel: "openai/gpt-5.5",
    } as unknown as Plan;
    expect(scoringVersion(plan, "summarise", true)).toBe("v7/openai/gpt-5.5");
    expect(scoringVersion({ ...plan, judgeModel: own.model, judge: own }, "summarise", true)).toBe(
      "v7/google/gemini-3.7-flash",
    );
    // Where the judge's marks are not in the score, its name is not in the version (#1048).
    expect(scoringVersion(plan, "summarise", false)).toBe("v7");
  });

  it("plans a run with the judge it names, and says what is wrong with a name", async () => {
    const bench = benchConfig(env);
    const planned = (request: Record<string, unknown>) =>
      planRun({
        request: RunRequestInput.parse({ workloads: { summarise: {} }, budgetEur: 1, ...request }),
        base: BASE,
        catalogue: [],
        bench,
        dataset: (workload) => loadDataset(env, workload),
        planted: () => loadPlanted(env),
        monthLeft: 5_000_000,
      });
    const configured = await planned({ judged: true });
    expect(configured.plan.judgeModel).toBe(bench.judge.model);
    expect(configured.plan.judge).toBeUndefined();

    const own = await planned({ judged: true, judge: "google/gemini-3.7-flash 0.5 3" });
    expect(own.errors).toEqual([]);
    expect(own.plan.judgeModel).toBe("google/gemini-3.7-flash");
    expect(own.plan.judge).toEqual({
      model: "google/gemini-3.7-flash",
      price: { input: 0.5, output: 3 },
    });
    // The hold for each case is made at the named judge's price, here a cheaper one.
    expect(own.estimate[0]?.highest).toBeLessThan(configured.estimate[0]?.highest ?? 0);

    expect((await planned({ judged: true, judge: "google/gemini-3.7-flash" })).errors[0]).toMatch(
      /^judge: /,
    );
    expect((await planned({ judged: true, judge: "a/b 1 2\nc/d 1 2" })).errors).toContain(
      "judge: name one model.",
    );
    expect((await planned({ judge: "a/b 1 2" })).errors).toContain("judge: the run is not judged.");
  });

  it("is part of what a run's prompt says, so an older run's scores are marked (#1052)", async () => {
    const planned = await planRun({
      request: RunRequestInput.parse({ workloads: { summarise: {} }, budgetEur: 1 }),
      base: BASE,
      catalogue: [],
      bench: benchConfig(env),
      dataset: (workload) => loadDataset(env, workload),
      planted: () => loadPlanted(env),
      monthLeft: 5_000_000,
    });
    // The request has no choice of it: a run asks as the app does (decision 1003).
    expect(
      RunRequestInput.safeParse({ workloads: {}, budgetEur: 1, summaryInTwo: true }).success,
    ).toBe(false);
    const today = (await datasetIndex(env)).summarise;
    if (!today) throw new Error("no summarise set");
    const plan = planned.plan;
    expect(asksAsTheApp(plan, "summarise", today)).toBe(true);
    expect(scoringVersion(plan, "summarise", false)).toBe(`${today.version}+${today.prompt}`);
    expect(versionNote(plan, "summarise", today)).toBe("");

    // A word of the prompt changed since, or the run is from before prompts had a fingerprint.
    const changed = { ...today, prompt: "000000000000" };
    expect(asksAsTheApp(plan, "summarise", changed)).toBe(false);
    expect(versionNote(plan, "summarise", changed)).toBe(" (older prompt)");
    const before: Plan = { ...plan, datasets: { summarise: { version: "v1", cases: 24 } } };
    expect(asksAsTheApp(before, "summarise", today)).toBe(false);
    expect(versionNote(before, "summarise", today)).toBe(" (older prompt; older dataset)");
  });
});
