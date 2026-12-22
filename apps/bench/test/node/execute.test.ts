import type { Runner } from "@library/ai";
import { describe, expect, it, vi } from "vitest";
import { executeCase } from "../../src/execute";
import { BASE, chat, noMedia, say } from "./fixtures";

// A scorer that makes one metered model call and then throws (#280).
vi.mock("../../src/scoring", async (original) => ({
  ...(await original<typeof import("../../src/scoring")>()),
  scoreCase: async (
    _workload: string,
    _case: unknown,
    ctx: { models: { chat: (...args: unknown[]) => Promise<string> } },
  ) => {
    await ctx.models.chat("repair", [{ role: "user", content: "Fix this." }], "standard", {
      maxTokens: 100,
    });
    throw new Error("the scorer broke");
  },
}));

describe("a case whose scorer throws (#280)", () => {
  it("fails with what its calls cost, not zero", async () => {
    const runner: Runner = async () => ({
      ...say("Fixed."),
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    });
    const executed = await executeCase({
      workload: "repair",
      case: { id: "c" } as never,
      shared: null,
      candidate: { key: "@cf/test/cand", setting: chat("@cf/test/cand"), baseline: false },
      base: BASE,
      bench: {
        judge: { model: "judge", price: { input: 1, output: 1 } },
        voices: {
          en: { model: "tts", speaker: "a" },
          es: { model: "tts", speaker: "b" },
          price: 1,
        },
        budget: { monthEur: 100, runEur: 10 },
        parallel: 1,
      },
      judged: false,
      candidateRunner: runner,
      judgeRunner: runner,
      media: () => noMedia,
    });
    expect(executed.outcome).toMatchObject({ status: "failed", score: 0 });
    expect(executed.outcome.note).toContain("the scorer broke");
    expect(executed.usage).toMatchObject({ input: 1000, output: 100 });
    expect(executed.cost).toBeGreaterThan(0);
  });
});
