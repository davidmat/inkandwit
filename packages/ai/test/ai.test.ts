import { describe, expect, it } from "vitest";
import { admits, budgetLevel, nextMonthStart, worse } from "../src/budget.ts";
import { cascade } from "../src/cascade.ts";
import { applySettings, costMicroEur, settingOf, type WorkloadConfig } from "../src/config.ts";
import { CallTimedOut } from "../src/deadline.ts";
import { decideEnrichment } from "../src/enrich.ts";
import { CallFailed, replyOf } from "../src/fault.ts";
import { findQuote, namesByLabel, proposeLinks, STARTER_RELATION_TYPES } from "../src/links.ts";
import { visualPass, watchTranscript } from "../src/media.ts";
import {
  BudgetRefused,
  type Call,
  type Gate,
  Models,
  normaliseAnswer,
  parseJsonReply,
  parseVtt,
  providerBody,
  type Runner,
  replyText,
  requestQuestions,
  THINKING_ROOM,
} from "../src/models.ts";

const config: WorkloadConfig = {
  eurPerUsd: 1,
  prices: {
    decide: { input: 1, output: 0 },
    embed: { input: 1, output: 0 },
    repair: { input: 1, output: 1 },
    summarise: { input: 1, output: 1 },
    relate: { input: 1, output: 1 },
    watch: { input: 1, output: 1 },
    transcribe: { input: 10, output: 0 },
    agent: { input: 1, output: 1 },
    websearch: { input: 7000, output: 0 },
    describe: { input: 1, output: 1 },
    recipe: { input: 1, output: 1 },
  },
  decide: { model: "decision-model", caseField: "input" },
  embed: { model: "embedding-model", protocol: "workers-ai", dimensions: 3, minSimilarity: 0.5 },
  watch: { model: "video-model", protocol: "gemini" },
  transcribe: { model: "speech-model", chunkBytes: 1024 },
  websearch: { model: "search-provider", limit: 8 },
};

function gate(admitted: (workload: string, priority: string) => boolean = () => true) {
  const recorded: { workload: string; priority: string; cost: number; call: Call }[] = [];
  const g: Gate = {
    admit: async (workload, priority) => admitted(workload, priority),
    record: async (workload, priority, _usage, cost, call) => {
      recorded.push({ workload, priority, cost, call });
    },
  };
  return { gate: g, recorded };
}

const chatReply = (content: unknown) => ({
  choices: [
    { message: { content: typeof content === "string" ? content : JSON.stringify(content) } },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 10 },
});

const questions = {
  related: { type: "noul" as const, instructions: "Related?" },
  relation: {
    type: "choice" as const,
    instructions: "Which?",
    criteria: { supports: "s", extends: "e" },
  },
};

describe("cascade", () => {
  it("accepts confident decisions without calling a generative model", async () => {
    const calls: string[] = [];
    const runner: Runner = async (model, body) => {
      calls.push(model);
      expect(body).toHaveProperty("input", "the case");
      return {
        answers: { related: { noul: 0.95 }, relation: { choice: "supports", confidence: 0.9 } },
      };
    };
    const { gate: g, recorded } = gate();
    const result = await cascade(new Models(config, runner, g), {
      state: "the case",
      questions,
      thresholds: { default: 0.8 },
      escalateTo: "relate",
      priority: "essential",
      escalationPriority: "optional",
    });
    expect(calls).toEqual(["decision-model"]);
    expect(result.escalated).toEqual([]);
    expect(result.answers.related).toMatchObject({ value: true, by: "decision" });
    expect(result.answers.relation).toMatchObject({ value: "supports", by: "decision" });
    expect(recorded.map((r) => r.workload)).toEqual(["decide"]);
  });

  it("escalates answers below the threshold to the generative alias", async () => {
    const calls: string[] = [];
    const runner: Runner = async (model) => {
      calls.push(model);
      if (model === "decision-model")
        return {
          answers: { related: { noul: 0.92 }, relation: { choice: "supports", confidence: 0.4 } },
        };
      return chatReply({ relation: { answer: "extends", confidence: 0.85 } });
    };
    const result = await cascade(new Models(config, runner, gate().gate), {
      state: "the case",
      questions,
      thresholds: { default: 0.8 },
      escalateTo: "relate",
      priority: "essential",
    });
    expect(calls).toEqual(["decision-model", "dynamic/relate"]);
    expect(result.escalated).toEqual(["relation"]);
    expect(result.answers.related).toMatchObject({ value: true, by: "decision" });
    expect(result.answers.relation).toMatchObject({ value: "extends", by: "generative" });
  });

  it("keeps the decision model's guess when the budget refuses escalation", async () => {
    const runner: Runner = async () => ({
      answers: { related: { noul: 0.6 }, relation: { choice: "supports", confidence: 0.4 } },
    });
    const result = await cascade(
      new Models(config, runner, gate((_, p) => p !== "optional").gate),
      {
        state: "the case",
        questions,
        thresholds: { default: 0.8 },
        escalateTo: "relate",
        priority: "essential",
        escalationPriority: "optional",
      },
    );
    expect(result.reduced).toBe(true);
    expect(result.answers.relation).toMatchObject({ value: "supports", by: "decision" });
  });

  it("keeps no answer outside the question as a guess when the budget refuses escalation (#265)", async () => {
    const runner: Runner = async () => ({
      answers: { related: { noul: 0.6 }, relation: { choice: "made-up", confidence: 0.99 } },
    });
    const result = await cascade(
      new Models(config, runner, gate((_, p) => p !== "optional").gate),
      {
        state: "the case",
        questions,
        thresholds: { default: 0.8 },
        escalateTo: "relate",
        priority: "essential",
        escalationPriority: "optional",
      },
    );
    expect(result.reduced).toBe(true);
    expect(result.answers.related).toMatchObject({ value: true, by: "decision" });
    expect(result.answers.relation).toBeUndefined();
  });
});

describe("answers off the question, end to end (#265)", () => {
  it("never gives a triage off the scale, from the decision model or the generative one", async () => {
    for (const generated of [9, -3, "high"]) {
      const runner: Runner = async (model) =>
        model === "decision-model"
          ? { answers: { triage: { score: 9, confidence: 0.99 } } }
          : chatReply({ triage: { answer: generated, confidence: 0.9 } });
      const decided = await decideEnrichment(
        new Models(config, runner, gate().gate),
        {
          url: "https://example.com/a",
          title: "A",
          site: null,
          type: "article",
          typeSettled: true,
          language: "en",
          text: "Some text.",
        },
        {
          summary: "S.",
          keyPoints: ["K."],
          tags: [],
        },
        [],
        { topics: [] },
      );
      expect(decided.triage).toBeGreaterThanOrEqual(0);
      expect(decided.triage).toBeLessThanOrEqual(1);
      expect(decided.triage).toBe(0.5);
    }
  });

  it("proposes no link with a relation the library does not have", async () => {
    for (const generated of ["made_up", "constructor", "toString", "__proto__"]) {
      const runner: Runner = async (model) =>
        model === "decision-model"
          ? {
              answers: {
                related_0: { noul: 0.99 },
                relation_0: { choice: "made_up", confidence: 0.99 },
              },
            }
          : chatReply({ relation_0: { answer: generated, confidence: 0.9 } });
      const { links } = await proposeLinks(
        new Models(config, runner, gate().gate),
        { quote: "Ice is lighter than water.", note: null, itemTitle: "Ponds" },
        [{ kind: "item", id: "i2", title: "Lakes", text: "Lakes freeze from the top." }],
        [{ key: "supports", name: "supports", definition: "A supports B." }],
      );
      expect(links, generated).toEqual([]);
    }
  });
});

describe("what the explanation of a link may say (#1041)", () => {
  const propose = async (given: string, entry: Record<string, unknown>) => {
    const asked: string[] = [];
    const runner: Runner = async (model, body) => {
      if (model === "decision-model")
        return {
          answers: { related_0: { noul: 0.99 }, relation_0: { choice: given, confidence: 0.99 } },
        };
      asked.push(JSON.stringify(body));
      return chatReply({
        links: [
          {
            pair: 0,
            explanation: "The highlight and “Hectography” describe the same mirror image.",
            sourceQuote: "the wax is a mirror image",
            targetQuote: "takes it up as a mirror image",
            ...entry,
          },
        ],
      });
    };
    const { links } = await proposeLinks(
      new Models(config, runner, gate().gate),
      { quote: "On a master the wax is a mirror image.", note: null, itemTitle: "Duplicators" },
      [
        {
          kind: "item",
          id: "i2",
          title: "Hectography",
          text: "The gelatin takes it up as a mirror image.",
        },
      ],
      STARTER_RELATION_TYPES,
    );
    return { links, asked };
  };

  it("lets the call that reads both texts change the relation, and confirm a contradiction", async () => {
    expect((await propose("contradicts", { relation: "supports" })).links).toMatchObject([
      { relationType: "supports", decidedBy: "generative" },
    ]);
    expect((await propose("contradicts", { relation: "contradicts" })).links).toMatchObject([
      { relationType: "contradicts", decidedBy: "decision" },
    ]);
    // Not confirmed, refused, or a relation nobody has: no link.
    expect((await propose("contradicts", {})).links).toEqual([]);
    expect((await propose("contradicts", { keep: false })).links).toEqual([]);
    expect((await propose("supports", { relation: "made_up" })).links).toEqual([]);
    // A contradiction raises a card, so this call alone does not make one.
    expect((await propose("supports", { relation: "contradicts" })).links).toEqual([]);
    // The name of a relation is as good as its key.
    expect((await propose("supports", { relation: "example of" })).links).toMatchObject([
      { relationType: "example_of" },
    ]);
    expect((await propose("example_of", {})).asked.join()).toContain(
      "proposed relation: example_of",
    );
    expect((await propose("supports", {})).links).toMatchObject([{ relationType: "supports" }]);
  });

  it("names the texts as the member knows them, and keeps no explanation that does not", async () => {
    const { asked } = await propose("supports", {});
    expect(asked.join()).not.toMatch(/\bB\d|Passage A|\bA \(from/);
    expect(
      (await propose("supports", { explanation: "A states this and B0 backs it." })).links,
    ).toEqual([]);
    for (const named of ["A says so.", "It backs A's claim.", "So does B.", "Passage 0 agrees."])
      expect(namesByLabel(named, "a text"), named).toBe(true);
    for (const plain of [
      "A later study finds the same.",
      "Both say a B-tree is balanced.",
      "A queue drains faster.",
    ])
      expect(namesByLabel(plain, "a text"), plain).toBe(false);
    expect(namesByLabel("Both explain the B2 visa.", "How a B2 visa works")).toBe(false);
  });
});

describe("a generative choice named like an object's own property (#265)", () => {
  it("is not taken as a choice", async () => {
    for (const generated of ["constructor", "toString", "__proto__"]) {
      const runner: Runner = async (model) =>
        model === "decision-model"
          ? {
              answers: {
                related: { noul: 0.95 },
                relation: { choice: "supports", confidence: 0.1 },
              },
            }
          : chatReply({ relation: { answer: generated, confidence: 0.9 } });
      const result = await cascade(new Models(config, runner, gate().gate), {
        state: "the case",
        questions,
        thresholds: { default: 0.8 },
        escalateTo: "relate",
        priority: "essential",
      });
      expect(result.answers.relation, generated).toMatchObject({
        value: "supports",
        by: "decision",
      });
    }
  });
});

describe("cascade under a closing budget", () => {
  it("keeps the decision model's guess when the budget closes between the check and the call (#265)", async () => {
    const runner: Runner = async () => ({
      answers: { related: { noul: 0.6 }, relation: { choice: "supports", confidence: 0.4 } },
    });
    let checks = 0;
    // The decision call and the check before escalating pass; the escalation itself is refused.
    const result = await cascade(
      new Models(config, runner, gate((w) => w !== "relate" || ++checks < 2).gate),
      {
        state: "the case",
        questions,
        thresholds: { default: 0.8 },
        escalateTo: "relate",
        priority: "essential",
      },
    );
    expect(result.reduced).toBe(true);
    expect(result.answers.relation).toMatchObject({ value: "supports", by: "decision" });
  });
});

describe("budget", () => {
  it("reduces at 80% and keeps only essential calls at 100%", () => {
    expect(budgetLevel(79, 100)).toBe("normal");
    expect(budgetLevel(80, 100)).toBe("reduced");
    expect(budgetLevel(100, 100)).toBe("essential-only");
    expect(admits("reduced", "optional")).toBe(false);
    expect(admits("reduced", "standard")).toBe(true);
    expect(admits("essential-only", "standard")).toBe(false);
    expect(admits("essential-only", "essential")).toBe(true);
    // From twice the allowance the account rests: a new save's summary waits too (decision 767).
    expect(budgetLevel(199, 100)).toBe("essential-only");
    expect(budgetLevel(200, 100)).toBe("resting");
    expect(admits("resting", "essential")).toBe(false);
    expect(admits("resting", "standard")).toBe(false);
    // No allowance is no spend at all.
    expect(budgetLevel(0, 0)).toBe("resting");
    expect(worse("reduced", "essential-only")).toBe("essential-only");
    expect(worse("resting", "normal")).toBe("resting");
    expect(nextMonthStart(Date.UTC(2026, 11, 19, 10))).toBe(Date.UTC(2027, 0, 1));
  });
});

describe("models", () => {
  it("normalises decision answers", () => {
    expect(normaliseAnswer({ type: "noul", instructions: "" }, { noul: 0.1 })).toEqual({
      value: false,
      confidence: 0.9,
    });
    expect(
      normaliseAnswer(
        { type: "choice", instructions: "", criteria: { a: "A", b: "B" } },
        { choice: "b", probabilities: { a: 0.3, b: 0.7 } },
      ),
    ).toEqual({ value: "b", confidence: 0.7 });
  });

  it("gives no confidence to an answer outside the question (#265)", () => {
    const choice = { type: "choice" as const, instructions: "", criteria: { a: "A" } };
    const score = { type: "score" as const, instructions: "", criteria: ["low", "mid", "high"] };
    expect(normaliseAnswer(choice, { choice: "made-up", confidence: 0.99 })).toMatchObject({
      confidence: 0,
      invalid: true,
    });
    expect(normaliseAnswer(score, { score: 7, confidence: 0.9 }).confidence).toBe(0);
    expect(normaliseAnswer(score, { score: "lots" as never, confidence: 0.9 }).confidence).toBe(0);
    expect(normaliseAnswer(score, { score: 2, confidence: 3 })).toEqual({
      value: 2,
      confidence: 0,
    });
    expect(normaliseAnswer(score, { score: 1, confidence: 0.8 })).toEqual({
      value: 1,
      confidence: 0.8,
    });
    // A yes/no probability outside 0..1, or not a number at all, is no answer.
    const noul = { type: "noul" as const, instructions: "" };
    for (const p of [5, -3, Number.NaN, Number.POSITIVE_INFINITY])
      expect(normaliseAnswer(noul, { noul: p }), String(p)).toMatchObject({
        confidence: 0,
        invalid: true,
      });
    expect(normaliseAnswer(noul, { noul: 0.9 })).toEqual({ value: true, confidence: 0.9 });
  });

  it("counts Gemini's thinking as output, and a paid empty reply before its fallback (#265)", async () => {
    const usage: { input: number; output: number }[] = [];
    const g: Gate = {
      admit: async () => true,
      record: async (_w, _p, counted) => {
        usage.push(counted);
      },
    };
    const runner: Runner = async (model) =>
      model === "chat-a"
        ? {
            choices: [{ message: { content: "" } }],
            usage: { prompt_tokens: 50, completion_tokens: 0 },
          }
        : {
            candidates: [{ content: { parts: [{ text: "answer" }] } }],
            usageMetadata: {
              promptTokenCount: 10,
              candidatesTokenCount: 5,
              thoughtsTokenCount: 40,
            },
          };
    const models = new Models(
      applySettings(config, {
        summarise: {
          kind: "chat",
          model: "chat-a",
          fallback: "chat-b",
          price: { input: 1, output: 1 },
        },
      }),
      runner,
      g,
    );
    expect(
      await models.chat("summarise", [{ role: "user", content: "hi" }], "standard", {
        maxTokens: 100,
      }),
    ).toBe("answer");
    expect(usage).toEqual([
      { input: 50, output: 0 },
      { input: 10, output: 45 },
    ]);
  });

  describe("a call that fails (#985)", () => {
    const withFallback = applySettings(config, {
      summarise: {
        kind: "chat",
        model: "first",
        fallback: "second",
        price: { input: 1, output: 1 },
      },
    });
    const hi = [{ role: "user" as const, content: "hi" }];
    /** Answers in turn; a number is a fault of that status. */
    const inTurn = (...answers: (string | number)[]) => {
      const asked: string[] = [];
      const runner: Runner = async (model) => {
        asked.push(model);
        const answer = answers.shift();
        if (typeof answer === "number") throw new CallFailed(model, answer, "");
        return chatReply(answer);
      };
      return { asked, runner };
    };
    const json = (runner: Runner, g: Gate, told?: (call: Call) => void) =>
      new Models(withFallback, runner, g).chatJson("summarise", hi, "standard", {
        maxTokens: 100,
        check: (value) => {
          if (!(value as { a?: number }).a) throw new Error("no a");
          return value;
        },
        ...(told ? { told } : {}),
      });

    it("tries the first model again when the fault passes, and books its answer once", async () => {
      const { asked, runner } = inTurn(503, "yes");
      const { gate: g, recorded } = gate();
      const models = new Models(withFallback, runner, g);
      expect(await models.chat("summarise", hi, "standard", { maxTokens: 9 })).toBe("yes");
      expect(asked).toEqual(["first", "first"]);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.call).toMatchObject({ model: "first", fallback: false });
    });

    it("asks the fallback at once after a fault that does not pass, and says who answered", async () => {
      const { asked, runner } = inTurn(404, '{"a": 1}');
      const { gate: g, recorded } = gate();
      let told: Call | undefined;
      expect(
        await json(runner, g, (call) => {
          told = call;
        }),
      ).toEqual({ a: 1 });
      expect(asked).toEqual(["first", "second"]);
      expect(told).toMatchObject({ model: "second", fallback: true });
      expect(recorded.map((r) => r.call.model)).toEqual(["second"]);
    });

    it("asks the fallback, and not the same model a third time, when an answer fails its check twice", async () => {
      const { asked, runner } = inTurn("{}", "not JSON", '{"a": 2}');
      const { gate: g, recorded } = gate();
      expect(await json(runner, g)).toEqual({ a: 2 });
      expect(asked).toEqual(["first", "first", "second"]);
      // Every one of them was paid for.
      expect(recorded.map((r) => r.call.fallback)).toEqual([false, false, true]);
    });

    it("gives the fallback one try", async () => {
      const { asked, runner } = inTurn("{}", "{}", "{}", '{"a": 3}');
      await expect(json(runner, gate().gate)).rejects.toThrow("no a");
      expect(asked).toEqual(["first", "first", "second"]);
    });

    it("reads the binding's raw response, and a fault's status from it", async () => {
      expect(await replyOf("m", Response.json({ response: "x" }))).toEqual({ response: "x" });
      expect(await replyOf("m", { response: "x" })).toEqual({ response: "x" });
      const fault = await replyOf(
        "m",
        Response.json({ errors: [{ message: "too many" }] }, { status: 429 }),
      ).catch((error) => error);
      expect(fault).toMatchObject({ status: 429, message: "the model m answered 429: too many" });
    });
  });

  it("embeds a search as a query where the model has words for it, and a text as a text (#988)", async () => {
    const bodies: unknown[] = [];
    const runner: Runner = async (_model, body) => {
      bodies.push(body);
      return { data: [[0, 0, 1]] };
    };
    const instruction = "Find what answers the search";
    const embed = { ...config.embed, dimensions: 3, protocol: "workers-ai" as const };
    const ask = async (setting: typeof config.embed, as?: "query") =>
      new Models({ ...config, embed: setting }, runner, gate().gate).embed(["x"], "standard", as);
    await ask({ ...embed, queryInstruction: instruction }, "query");
    await ask({ ...embed, queryInstruction: instruction });
    // Until the floor was measured with the instruction, a search is sent as before.
    await ask(embed, "query");
    await ask({ ...embed, protocol: "openai", queryInstruction: instruction }, "query");
    expect(bodies).toEqual([
      { queries: ["x"], instruction },
      { text: ["x"] },
      { text: ["x"] },
      { input: ["x"], dimensions: 3 },
    ]);
  });

  it("holds a search to a floor of its own only where it embeds one apart (decision 1980)", () => {
    const floors = (more: Partial<typeof config.embed>) => {
      const models = new Models(
        { ...config, embed: { ...config.embed, ...more } },
        async () => ({}),
        gate().gate,
      );
      return [models.minSimilarity, models.queryMinSimilarity];
    };
    expect(floors({})).toEqual([0.5, 0.5]);
    expect(floors({ queryInstruction: "Find it", queryMinSimilarity: 0.3 })).toEqual([0.5, 0.3]);
    expect(floors({ queryInstruction: "Find it" })).toEqual([0.5, 0.5]);
    expect(floors({ queryMinSimilarity: 0.3 })).toEqual([0.5, 0.5]);
  });

  it("sends how hard to think to a model that takes a level, and to no other (#984)", async () => {
    const bodies: [string, unknown][] = [];
    const runner: Runner = async (model, body) => {
      bodies.push([model, (body as { output_config?: unknown }).output_config]);
      if (model.startsWith("anthropic/")) throw new CallFailed(model, 404, "");
      return chatReply("ok");
    };
    const setting = {
      kind: "chat" as const,
      model: "anthropic/a",
      fallback: "@cf/b",
      effort: "low" as const,
      price: { input: 1, output: 1 },
    };
    const models = new Models(
      applySettings(config, { summarise: setting, describe: setting }),
      runner,
      gate().gate,
    );
    await models.chat("summarise", [{ role: "user", content: "hi" }], "standard", { maxTokens: 9 });
    await models.describe(null, "Describe.", "A heron.", "standard");
    expect(bodies).toEqual([
      ["anthropic/a", { effort: "low" }],
      ["@cf/b", undefined],
      ["anthropic/a", { effort: "low" }],
      ["@cf/b", undefined],
    ]);
  });

  it("books a video answered without text, and one that does not say its tokens at the most (#987)", async () => {
    const usages: { input: number; output: number }[] = [];
    const g: Gate = {
      admit: async () => true,
      record: async (_w, _p, usage) => {
        usages.push(usage);
      },
    };
    const watch = (reply: unknown) =>
      new Models(config, async () => reply, g).watch("https://youtu.be/x", "Say it.", "standard", {
        maxTokens: 100,
      });
    await expect(
      watch({
        candidates: [{ content: { parts: [] }, finishReason: "MAX_TOKENS" }],
        usageMetadata: { promptTokenCount: 90_000, thoughtsTokenCount: 4_000 },
      }),
    ).rejects.toThrow("cut off");
    expect(usages).toEqual([{ input: 90_000, output: 4_000 }]);
    await watch({ candidates: [{ content: { parts: [{ text: "Said." }] } }] });
    expect(usages[1]?.input).toBeGreaterThan(100_000);
  });

  it("sends yes/no criteria in the shape of the configured decision model", () => {
    const qs = {
      q: { type: "noul" as const, instructions: "?", criteria: { true: "yes", false: "no" } },
    };
    expect(requestQuestions(qs, "state")).toBe(qs);
    expect(requestQuestions(qs, "input").q).toEqual({
      type: "noul",
      instructions: "?",
      criteria: { true_description: "yes", false_description: "no" },
    });
  });

  it("reads OpenAI, Workers AI and Anthropic replies", () => {
    expect(replyText({ choices: [{ message: { content: "a" } }] })).toBe("a");
    expect(replyText({ response: "b" })).toBe("b");
    expect(replyText({ content: [{ type: "thinking" }, { type: "text", text: "c" }] })).toBe("c");
    expect(
      providerBody("anthropic/model", {
        messages: [
          { role: "system", content: "s" },
          { role: "user", content: "u" },
        ],
      }),
    ).toEqual({ messages: [{ role: "user", content: "u" }], system: "s", max_tokens: 1024 });
  });

  it("reads JSON out of fenced or chatty replies", () => {
    expect(parseJsonReply('Sure:\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(parseJsonReply('Here it is {"a": {"b": 2}} done')).toEqual({ a: { b: 2 } });
  });

  it("reads the near-JSON a fallback model writes (#205)", () => {
    // A comma missing between list items and between keys, and a trailing comma.
    expect(
      parseJsonReply('{"keyPoints": ["one" "two",], "language": "en"\n "tags": ["a"]}'),
    ).toEqual({ keyPoints: ["one", "two"], language: "en", tags: ["a"] });
    // A list written as the same key once per item, for a key the caller names as a list.
    expect(
      parseJsonReply(
        '{"summary": "s", "keyPoints": "one", "keyPoints": "two", "keyPoints": ["three"]}',
        { lists: ["keyPoints"] },
      ),
    ).toEqual({ summary: "s", keyPoints: ["one", "two", "three"] });
    // A list written without its brackets (Mistral Small, bench run of Dec 12), and a lone string.
    expect(
      parseJsonReply(
        '{"summary": "s",\n "keyPoints":  "one",\n "two",\n "three",\n "whyItMatters": "w", "tags": "t"}',
        { lists: ["keyPoints", "tags"] },
      ),
    ).toEqual({ summary: "s", keyPoints: ["one", "two", "three"], whyItMatters: "w", tags: ["t"] });
    expect(parseJsonReply('{"keyPoints": "one", "two"}', { lists: ["keyPoints"] })).toEqual({
      keyPoints: ["one", "two"],
    });
    // Without being named as a list, such a reply is still refused.
    expect(() => parseJsonReply('{"keyPoints": "one", "two"}')).toThrow();
    // Any other repeated key keeps its last value, as JSON.parse does.
    expect(parseJsonReply('{"summary": "a", "summary": "b"}', { lists: ["keyPoints"] })).toEqual({
      summary: "b",
    });
    // "__proto__" is an own key, as with JSON.parse.
    const odd = parseJsonReply('{"__proto__": {"x": 1}}') as Record<string, unknown>;
    expect(Object.hasOwn(odd, "__proto__")).toBe(true);
    expect((odd as { x?: unknown }).x).toBeUndefined();
    // Strings keep their escapes, brackets and commas.
    expect(parseJsonReply('{"a": "x, \\"y\\" [z]" "b": [1 2.5 -3e2 true null]}')).toEqual({
      a: 'x, "y" [z]',
      b: [1, 2.5, -300, true, null],
    });
  });

  it("still refuses a reply that is not JSON", () => {
    expect(() => parseJsonReply('{"a": "unclosed}')).toThrow();
    expect(() => parseJsonReply("{a: 1}")).toThrow();
    expect(() => parseJsonReply('{"a": [1, 2}')).toThrow();
    expect(() => parseJsonReply('{"a": maybe}')).toThrow();
  });

  it("refuses an embedding of the wrong size", async () => {
    const models = new Models(config, async () => ({ data: [[1, 2]] }), gate().gate);
    await expect(models.embed(["x"], "essential")).rejects.toThrow(/expected 1 of 3/);
  });

  it("finds quotes despite whitespace and quotation-mark differences", () => {
    expect(findQuote("it’s  a  test", "Well, it's a test.")).toBe("it's a test");
    expect(findQuote("not there", "Well, it's a test.")).toBeNull();
  });
});

describe("provider pinning", () => {
  it("routes a model to the provider configured for its author, and leaves others alone", async () => {
    const routes: { model: string; route: unknown }[] = [];
    const runner: Runner = async (model, _body, _workload, route) => {
      routes.push({ model, route });
      return { candidates: [{ content: { parts: [{ text: "{}" }] } }], answers: {} };
    };
    const pinned = { ...config, providers: { google: "google-ai-studio" } };
    const models = new Models(pinned, runner, gate().gate);
    await models.watch("https://youtu.be/abc", "Say hi", "essential");
    await models.decide("case", {}, "essential");
    expect(routes).toEqual([
      { model: "video-model", route: {} },
      { model: pinned.decide.model, route: {} },
    ]);
    const google = new Models(
      { ...pinned, watch: { model: "google/video", protocol: "gemini" } },
      runner,
      gate().gate,
    );
    await google.watch("https://youtu.be/abc", "Say hi", "essential");
    expect(routes.at(-1)).toEqual({
      model: "google/video",
      route: { provider: "google-ai-studio" },
    });
  });
});

describe("media workloads", () => {
  it("watch sends the video address in Gemini's shape and reads a Gemini reply", async () => {
    const sent: { model: string; body: unknown }[] = [];
    const runner: Runner = async (model, body) => {
      sent.push({ model, body });
      return {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    language: "en",
                    segments: [
                      { start: 4, end: 9, text: "  second " },
                      { start: 0, end: 4, text: "First words." },
                      { start: 9, end: 10, text: "" },
                    ],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 5000, candidatesTokenCount: 200 },
      };
    };
    const { gate: g, recorded } = gate();
    const models = new Models(config, runner, g);
    const transcript = await watchTranscript(models, "https://youtu.be/abc", "essential");
    expect(transcript).toEqual({
      language: "en",
      cues: [
        { start: 0, end: 4, text: "First words." },
        { start: 4, end: 9, text: "second" },
      ],
      partial: false,
    });
    expect(sent[0]?.model).toBe("video-model");
    const body = sent[0]?.body as {
      contents: { parts: Record<string, unknown>[] }[];
      generationConfig: Record<string, unknown>;
    };
    expect(body.contents[0]?.parts[0]).toEqual({
      fileData: { fileUri: "https://youtu.be/abc", mimeType: "video/*" },
    });
    expect(body.generationConfig.mediaResolution).toBe("MEDIA_RESOLUTION_LOW");
    expect(recorded).toMatchObject([{ workload: "watch", priority: "essential", cost: 5200 }]);
  });

  it("keeps a transcript when a few segments are malformed, and reads clock times", async () => {
    const runner: Runner = async () =>
      chatReply({
        language: "en",
        segments: [
          { start: 0, end: 4, text: "Kept." },
          { start: 4, end: "NaN", text: "End falls back to the start." },
          { start: "1:02", end: "1:05.5", text: "Clock times." },
          { start: null, end: 9, text: "No start: dropped." },
          { start: 10, end: 12 },
        ],
      });
    const transcript = await watchTranscript(
      new Models(config, runner, gate().gate),
      "https://youtu.be/abc",
      "essential",
    );
    expect(transcript.cues).toEqual([
      { start: 0, end: 4, text: "Kept." },
      { start: 4, end: 4, text: "End falls back to the start." },
      { start: 62, end: 65.5, text: "Clock times." },
    ]);
  });

  it("is told where to listen in a stretch, and keeps only what was said there", async () => {
    const asked: string[] = [];
    const answer = (...starts: number[]): Runner => {
      const segments = starts.map((start) => ({ start, end: start + 5, text: `At ${start}.` }));
      return async (_model, body) => {
        asked.push(JSON.stringify(body));
        return chatReply({ language: "en", segments });
      };
    };
    const heard = (runner: Runner) =>
      watchTranscript(
        new Models(config, runner, gate().gate),
        "https://youtu.be/abc",
        "essential",
        { start: 1800, end: 3600, of: 7200 },
      );
    // The sound of the whole video reaches the model, so it may write down all of it.
    const all = await heard(answer(0, 1799, 1800, 3599, 3600, 7000));
    expect(all.cues.map((cue) => cue.start)).toEqual([1800, 3599]);
    expect(all.partial).toBe(false);
    expect(asked[0]).toContain("from second 1800 to second 3600 of the video (0:30:00 to 1:00:00)");
    // A stretch of music or silence is whole, whatever was written down around it.
    expect(await heard(answer(1700, 3700, 7000))).toMatchObject({ cues: [], partial: false });
    expect(await heard(answer())).toMatchObject({ cues: [], partial: false });
  });

  it("keeps every whole segment when the JSON breaks part way through (#114)", async () => {
    // As Gemini answers on a long talk: the JSON turns to garbage after a few segments.
    const broken =
      '{"language": "en", "segments": [{"start": 0, "end": 4, "text": "First, \\"quoted\\"."}, ' +
      '{"start": 4, "end": 9, "text": "Second."}, {"start": 9, end: 12 text "lost"}, ' +
      '{"text": "After the break.", "end": "0:15", "start": "0:12"}, {"start": 15, "end"';
    const transcript = await watchTranscript(
      new Models(config, async () => chatReply(broken), gate().gate),
      "https://youtu.be/abc",
      "essential",
    );
    expect(transcript).toEqual({
      language: "en",
      cues: [
        { start: 0, end: 4, text: 'First, "quoted".' },
        { start: 4, end: 9, text: "Second." },
        { start: 12, end: 15, text: "After the break." },
      ],
      partial: true,
    });
    // A broken reply whose pieces have no usable time fails too, and the language comes only
    // from before the list, not from a piece's text.
    await expect(
      watchTranscript(
        new Models(
          config,
          async () =>
            chatReply('{"segments": [{"start": "soon", "text": "\\"language\\": \\"de\\""}, {"st'),
          gate().gate,
        ),
        "https://youtu.be/abc",
        "essential",
      ),
    ).rejects.toThrow(/no readable segments/);
    const lone = await watchTranscript(
      new Models(
        config,
        async () =>
          chatReply(
            '{"segments": [{"start": 1, "end": 2, "text": "\\"language\\": \\"de\\""}, {"st',
          ),
        gate().gate,
      ),
      "https://youtu.be/abc",
      "essential",
    );
    expect(lone.language).toBeNull();
    // A reply with nothing to keep still fails, so the item says its transcript is missing.
    await expect(
      watchTranscript(
        new Models(config, async () => chatReply('{"language": "en", "segm'), gate().gate),
        "https://youtu.be/abc",
        "essential",
      ),
    ).rejects.toThrow(/no readable segments/);
  });

  it("the visual pass returns timed scenes", async () => {
    const runner: Runner = async () =>
      chatReply({ scenes: [{ start: 12, end: 30, text: "A slide titled Queues" }] });
    const models = new Models(config, runner, gate().gate);
    expect(await visualPass(models, "https://youtu.be/abc", "optional")).toEqual({
      scenes: [{ start: 12, end: 30, text: "A slide titled Queues" }],
      partial: false,
    });
    // Broken JSON keeps the whole scenes, braces inside a scene's text included.
    const broken =
      '{"scenes": [{"start": 1, "end": 2, "text": "Code: if (x) { y(); }"}, {"start": 3, end 4}, ' +
      '{"text": "A brace } alone", "start": 5, "end": 6}, {"start": 7, "te';
    expect(
      await visualPass(
        new Models(config, async () => chatReply(broken), gate().gate),
        "https://youtu.be/abc",
        "optional",
      ),
    ).toEqual({
      scenes: [
        { start: 1, end: 2, text: "Code: if (x) { y(); }" },
        { start: 5, end: 6, text: "A brace } alone" },
      ],
      partial: true,
    });
  });

  it("transcribe sends base64 audio and meters seconds of audio", async () => {
    const sent: Record<string, unknown>[] = [];
    const runner: Runner = async (_model, body) => {
      sent.push(body as Record<string, unknown>);
      return {
        text: "Hello there. General.",
        vtt: "WEBVTT\n\n00:00.000 --> 00:02.500\nHello there.\n\n00:02.500 --> 00:04.000\nGeneral.\n",
        transcription_info: { duration: 61.2, language: "en" },
      };
    };
    const { gate: g, recorded } = gate();
    const models = new Models(config, runner, g);
    const result = await models.transcribe(new Uint8Array([1, 2, 3]), "essential");
    expect(sent[0]?.audio).toBe("AQID");
    expect(result).toEqual({
      cues: [
        { start: 0, end: 2.5, text: "Hello there." },
        { start: 2.5, end: 4, text: "General." },
      ],
      duration: 61.2,
      language: "en",
    });
    // 62 seconds at 10 dollars per million seconds.
    expect(recorded[0]?.cost).toBe(620);
  });

  it("reads WebVTT and SRT cues, without tags and rolling repeats", () => {
    const vtt = `WEBVTT
Kind: captions

1
00:00:01.000 --> 00:00:03.000 align:start
<c>Welcome</c> to the &amp; show

00:00:03.000 --> 00:00:05.000
Welcome to the & show
and more

00:01:05,5 --> 00:01:07,25
Last`;
    expect(parseVtt(vtt)).toEqual([
      { start: 1, end: 3, text: "Welcome to the & show" },
      { start: 3, end: 5, text: "and more" },
      { start: 65.5, end: 67.25, text: "Last" },
    ]);
  });
});

describe("web search (decision 186)", () => {
  it("asks the configured provider, keeps web addresses and meters each search", async () => {
    const sent: { model: string; body: unknown; workload: string }[] = [];
    const runner: Runner = async (model, body, workload) => {
      sent.push({ model, body, workload });
      return {
        items: [
          {
            url: "https://a.example/one",
            title: "One",
            description: "The first.",
            lastModifiedDate: "2026-11-20T09:12:00",
          },
          { url: "https://b.example/two" },
          { url: "javascript:alert(1)", title: "Not a page" },
          { title: "No address" },
        ],
        metadata: { query: "q", requestId: "r", latencyMs: 5 },
      };
    };
    const { gate: g, recorded } = gate();
    const results = await new Models(config, runner, g).webSearch("queues", "optional", {
      limit: 20,
    });
    // The configured limit caps what a caller asks for.
    expect(sent).toEqual([
      { model: "search-provider", body: { query: "queues", limit: 8 }, workload: "websearch" },
    ]);
    expect(results).toEqual([
      {
        url: "https://a.example/one",
        title: "One",
        description: "The first.",
        modified: "2026-11-20T09:12:00",
      },
      {
        url: "https://b.example/two",
        title: "https://b.example/two",
        description: null,
        modified: null,
      },
    ]);
    // $7,000 per million searches: one search is $0.007, 7,000 micro-euros at one euro a dollar.
    expect(recorded).toMatchObject([{ workload: "websearch", priority: "optional", cost: 7000 }]);
  });

  it("refuses a reply without a results list, and makes no call past the budget", async () => {
    const { gate: g } = gate();
    await expect(
      new Models(config, async () => ({ error: "nope" }), g).webSearch("q", "optional"),
    ).rejects.toThrow(/no results list/);
    const { gate: closed } = gate(() => false);
    let called = false;
    await expect(
      new Models(
        config,
        async () => {
          called = true;
          return { items: [] };
        },
        closed,
      ).webSearch("q", "optional"),
    ).rejects.toBeInstanceOf(BudgetRefused);
    expect(called).toBe(false);
  });

  it("is a setting of its own kind in the admin portal", () => {
    expect(settingOf(config, "websearch")).toEqual({
      kind: "search",
      model: "search-provider",
      limit: 8,
      price: { input: 7000, output: 0 },
    });
    const applied = applySettings(config, {
      websearch: { kind: "search", model: "linkup", limit: 5, price: { input: 5000, output: 0 } },
    });
    expect(applied.websearch).toEqual({ model: "linkup", limit: 5 });
    expect(applied.prices.websearch).toEqual({ input: 5000, output: 0 });
  });
});

describe("the cost of a call (decision 1590)", () => {
  const priced = (price: WorkloadConfig["prices"]["agent"]) => ({
    ...config,
    prices: { ...config.prices, agent: price },
  });
  it("prices what the cache was read for and given apart from the rest of the prompt", () => {
    const usage = { input: 11_500, output: 100, cacheRead: 10_000, cacheWrite: 1_000 };
    const cached = priced({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 });
    expect(costMicroEur(cached, "agent", usage)).toBe(1_000 + 1_000 + 2_500 + 1_000);
    // A model typed by hand has no cache prices: the whole prompt at the input price, as before.
    expect(costMicroEur(priced({ input: 2, output: 10 }), "agent", usage)).toBe(24_000);
    // Counts that do not add up never take anything off the cost.
    const odd = { input: 0, output: 0, cacheRead: 10_000, cacheWrite: 0 };
    expect(costMicroEur(cached, "agent", odd)).toBe(1_000);
  });

  it("charges the whole call at the higher price once its prompt is long", () => {
    const haiku = priced({
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      above: { tokens: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 },
    });
    expect(costMicroEur(haiku, "agent", { input: 100_000, output: 1_000 })).toBe(10_500);
    expect(costMicroEur(haiku, "agent", { input: 100_001, output: 1_000 })).toBe(52_501);
    // What was read from the cache counts towards the length.
    const long = { input: 120_000, output: 0, cacheRead: 100_000 };
    expect(costMicroEur(haiku, "agent", long)).toBe(15_000);
  });
});

describe("the admin's settings (decision 179)", () => {
  it("lay a workload's model and price over the configuration, ignoring a setting of the wrong kind", () => {
    const applied = applySettings(config, {
      summarise: {
        kind: "chat",
        model: "chat-b",
        fallback: "chat-c",
        price: { input: 2, output: 3 },
      },
      embed: {
        kind: "embedding",
        model: "embedding-b",
        protocol: "openai",
        dimensions: 3,
        minSimilarity: 0.3,
        price: { input: 4, output: 0 },
      },
      decide: { kind: "chat", model: "wrong", price: { input: 9, output: 9 } },
    });
    expect(applied.summarise).toEqual({ model: "chat-b", fallback: "chat-c" });
    expect(applied.prices.summarise).toEqual({ input: 2, output: 3 });
    expect(applied.embed).toMatchObject({ model: "embedding-b", protocol: "openai" });
    expect(applied.decide).toEqual(config.decide);
    expect(applied.prices.decide).toEqual(config.prices.decide);
    // The configuration itself is unchanged.
    expect(config.summarise).toBeUndefined();
  });

  it("describe a chat alias without a model as its gateway route", () => {
    expect(settingOf(config, "relate")).toEqual({
      kind: "chat",
      model: "dynamic/relate",
      price: { input: 1, output: 1 },
    });
    expect(settingOf(config, "transcribe")).toMatchObject({ kind: "speech", chunkBytes: 1024 });
  });

  it("try the fallback model when the first one fails, and meter the call once", async () => {
    const tried: string[] = [];
    const runner: Runner = async (model) => {
      tried.push(model);
      if (model === "chat-a") throw new Error("provider down");
      return chatReply("from the fallback");
    };
    const g = gate();
    const models = new Models(
      applySettings(config, {
        summarise: {
          kind: "chat",
          model: "chat-a",
          fallback: "chat-b",
          price: { input: 1, output: 1 },
        },
      }),
      runner,
      g.gate,
    );
    expect(
      await models.chat("summarise", [{ role: "user", content: "hi" }], "standard", {
        maxTokens: 100,
      }),
    ).toBe("from the fallback");
    expect(tried).toEqual(["chat-a", "chat-b"]);
    expect(g.recorded).toHaveLength(1);
  });

  it("send an Anthropic model called by name its own request shape", async () => {
    const bodies: unknown[] = [];
    const models = new Models(
      applySettings(config, {
        relate: { kind: "chat", model: "anthropic/x", price: { input: 1, output: 1 } },
      }),
      async (_model, body) => {
        bodies.push(body);
        return {
          content: [{ type: "text", text: "ok" }],
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      },
      gate().gate,
    );
    await models.chat(
      "relate",
      [
        { role: "system", content: "s" },
        { role: "user", content: "u" },
      ],
      "standard",
      { maxTokens: 100 },
    );
    expect(bodies[0]).toMatchObject({ system: "s", messages: [{ role: "user", content: "u" }] });
  });

  it("get room to think on top of the answer, and lose no JSON to the limit unseen (#526)", async () => {
    const limits: unknown[] = [];
    const models = new Models(
      applySettings(config, {
        relate: {
          kind: "chat",
          model: "anthropic/x",
          fallback: "chat-b",
          price: { input: 1, output: 1 },
        },
      }),
      async (model, body) => {
        limits.push((body as { max_tokens: number }).max_tokens);
        const usage = { input_tokens: 1, output_tokens: 1 };
        return model === "anthropic/x"
          ? { content: [{ type: "text", text: '{"a": 1}, {"b' }], stop_reason: "max_tokens", usage }
          : chatReply('{"a": 2}');
      },
      gate().gate,
    );
    const ask = [{ role: "user" as const, content: "u" }];
    expect(await models.chatJson("relate", ask, "standard", { maxTokens: 100 })).toEqual({ a: 2 });
    // Words that end early are still words.
    expect(await models.chat("relate", ask, "standard", { maxTokens: 100 })).toContain('{"a": 1}');
    expect(limits).toEqual(Array(3).fill(100 + THINKING_ROOM));
  });

  it.each([
    [{ content: [], stop_reason: "max_tokens" }],
    [{ choices: [{ message: { content: "" }, finish_reason: "length" }] }],
    [{ candidates: [{ content: { parts: [] }, finishReason: "MAX_TOKENS" }] }],
  ])("say that a reply of nothing ended at its limit: %j", (reply) => {
    expect(() => replyText(reply)).toThrow("the model's reply was cut off at its limit");
  });
});

describe("a call that outlasted its deadline (decision 1515)", () => {
  const late: Runner = async () => {
    throw new CallTimedOut("a model");
  };

  it("is booked, and is still told as one that timed out when it cannot be", async () => {
    const kept = gate();
    const sound = new Uint8Array(160_000);
    await expect(
      new Models(config, late, kept.gate).transcribe(sound, "essential"),
    ).rejects.toThrow(CallTimedOut);
    expect(kept.recorded).toHaveLength(1);

    const broken: Gate = {
      admit: async () => true,
      record: async () => {
        throw new Error("the ledger is away");
      },
    };
    await expect(new Models(config, late, broken).transcribe(sound, "essential")).rejects.toThrow(
      CallTimedOut,
    );
  });

  it("is booked with the video it was to watch and the room it had to think", async () => {
    const booked = async (options: Parameters<Models["watch"]>[3]) => {
      let most = { input: 0, output: 0 };
      const kept: Gate = {
        admit: async () => true,
        record: async (_workload, _priority, usage) => {
          most = { input: usage.input, output: usage.output };
        },
      };
      await expect(
        new Models(config, late, kept).watch("https://youtu.be/abc", "", "standard", options),
      ).rejects.toThrow(CallTimedOut);
      return most;
    };
    expect(await booked({ maxTokens: 400, low: true, clip: { start: 10, end: 40 } })).toEqual({
      input: 3_000,
      output: 400 + THINKING_ROOM,
    });
    // A stretch of a longer video comes with the sound of all of it (decision 1988).
    const clip = { start: 1800, end: 3600, of: 7200 };
    expect((await booked({ maxTokens: 400, low: true, clip })).input).toBe(1800 * 100 + 5400 * 32);
    expect(await booked({ maxTokens: 16_000 })).toEqual({
      input: 30 * 60 * 300,
      output: 16_000 + THINKING_ROOM,
    });
  });
});
