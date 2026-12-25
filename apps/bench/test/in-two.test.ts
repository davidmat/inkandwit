import type { ChatMessage, Models } from "@library/ai";
import { describe, expect, it } from "vitest";
import type { SummariseCase } from "../src/cases";
import { asksAsTheApp, type Plan, scoringVersion, versionNote } from "../src/plan";
import { JUDGED, scoreCase } from "../src/scoring";
import { RunRequestInput } from "../src/start";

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

const context = (asked: ChatMessage[][], summaryInTwo: boolean) => ({
  models: models(asked),
  shared: null,
  judge: null,
  media: {} as never,
  ...(summaryInTwo ? { summaryInTwo: true } : {}),
});

const said = (messages: ChatMessage[] | undefined) =>
  (messages ?? []).map((m) => String(m.content)).join("\n");

describe("a summary in two calls", () => {
  it("gives the first call nothing of the owner, and the second no text of the item", async () => {
    const asked: ChatMessage[][] = [];
    const outcome = await scoreCase("summarise", CASE, context(asked, true));
    expect(outcome.status).toBe("ok");
    expect(asked).toHaveLength(2);
    expect(said(asked[0])).toContain("PASSAGE-OF-THE-ITEM");
    expect(said(asked[0])).not.toMatch(/OWNER-|owner/i);
    expect(said(asked[1])).toContain("OWNER-TOPIC");
    expect(said(asked[1])).toContain("OWNER-HIGHLIGHT");
    expect(said(asked[1])).toContain("A rooftop hive needs water close by.");
    expect(said(asked[1])).not.toContain("PASSAGE-OF-THE-ITEM");
  });

  it("is scored as the one call is, on the same parts", async () => {
    const one = await scoreCase("summarise", CASE, context([], false));
    const two = await scoreCase("summarise", CASE, context([], true));
    expect(two.parts).toEqual(one.parts);
    expect(two.output).toBe(one.output);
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
    const outcome = await scoreCase("summarise", CASE, { ...context([], true), models: broken });
    expect(outcome.status).toBe("failed");
    // The reply that failed is there to be read, after the one that did not.
    expect(outcome.output).toContain("A rooftop hive needs water close by.");
    expect(outcome.output.trimEnd().endsWith("---\n{}")).toBe(true);
  });

  it("is a run's choice, and its scores are a version of their own", () => {
    const request = RunRequestInput.parse({
      workloads: { summarise: {} },
      budgetEur: 1,
      summaryInTwo: true,
    });
    expect(request.summaryInTwo).toBe(true);
    expect(RunRequestInput.parse({ workloads: {}, budgetEur: 1 }).summaryInTwo).toBeUndefined();

    const plan = {
      workloads: {},
      base: {},
      datasets: { summarise: { version: "v7", cases: 24 }, repair: { version: "v2", cases: 24 } },
      judged: false,
      judgeModel: null,
    } as unknown as Plan;
    expect(scoringVersion(plan, "summarise", JUDGED)).toBe("v7");
    const inTwo = { ...plan, summaryInTwo: true };
    expect(scoringVersion(inTwo, "summarise", JUDGED)).toBe("v7/in-two");
    expect(scoringVersion(inTwo, "repair", JUDGED)).toBe("v2");

    // Such a score is not the model's in the app: it is marked where scores are listed, and
    // its run offers no default for the workload.
    expect(versionNote("v7", "v7")).toBe("");
    expect(versionNote("v7/judge-model", "v7")).toBe("");
    expect(versionNote("v6", "v7")).toBe(" (older)");
    expect(versionNote("v7/in-two", "v7")).toContain("asked in two calls");
    expect(versionNote("v7/in-two/judge-model", "v7")).toContain("asked in two calls");
    expect(versionNote("v6/in-two", "v7")).toBe(
      " (asked in two calls, not as the app asks; older)",
    );
    expect(asksAsTheApp(plan, "summarise")).toBe(true);
    expect(asksAsTheApp(inTwo, "summarise")).toBe(false);
    expect(asksAsTheApp(inTwo, "repair")).toBe(true);
  });
});
