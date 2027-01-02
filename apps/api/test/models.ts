/**
 * A stand-in for AI Gateway in tests (CLAUDE.md: model-dependent tests run offline). It answers
 * each workload in the reply shape the real models use, deterministically, and records every
 * request. Tests override answers per question name to drive the cascade down either path.
 */
import type { Runner } from "@library/ai";
import repairReply from "./fixtures/repair-response.json";
import websearchReply from "./fixtures/websearch-response.json";

export type RawAnswer = Record<string, unknown>;

export interface Call {
  model: string;
  body: Record<string, unknown>;
  workload: string;
}

const DIMENSIONS = 1024;

/** A bag-of-words vector: texts sharing words are near each other. */
export function fakeEmbedding(text: string, synonyms: Record<string, string> = {}): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    const word = synonyms[raw] ?? raw;
    let hash = 2166136261;
    for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 16777619);
    vector[(hash >>> 0) % DIMENSIONS] = (vector[(hash >>> 0) % DIMENSIONS] ?? 0) + 1;
  }
  const norm = Math.hypot(...vector) || 1;
  return vector.map((v) => v / norm);
}

export class FakeGateway {
  calls: Call[] = [];
  /** Raw decision answers by question name (exact, or a prefix ending in "_"). */
  answers: Record<string, RawAnswer> = {};
  /** Replaces the summarise reply. */
  renditions: Record<string, unknown> = {
    summary: "An article about saving things to a library.",
    keyPoints: ["Saving should be one click.", "Snapshots keep the original."],
    whyItMatters: "You save a lot of articles, and this explains how to keep them.",
    language: "en",
    tags: ["Saving", "snapshots", "Web Archiving"],
    topics: ["Personal Knowledge Management"],
  };
  conceptTitle: string | null = "Saving Things";
  /** The recall question asked of each passage, by its number (decision 1822). */
  recall: (passage: number) => string = (passage) => `What is idea ${passage} for?`;
  /** Words the embedding treats as the same, to stand in for meaning across languages. */
  synonyms: Record<string, string> = {};

  runner: Runner = async (model, body, workload) => {
    const b = body as Record<string, unknown>;
    this.calls.push({ model, body: b, workload });
    if (workload === "embed") {
      const texts = (b.text ?? b.queries ?? b.input) as string[];
      return {
        shape: [texts.length, DIMENSIONS],
        data: texts.map((t) => fakeEmbedding(t, this.synonyms)),
      };
    }
    if (workload === "decide") return this.decide(b);
    if (workload === "repair") return repairReply;
    if (workload === "watch") return this.watch(b);
    if (workload === "transcribe") return this.transcribe(b);
    if (workload === "websearch") return this.webResults;
    if (workload === "describe")
      return {
        choices: [{ message: { role: "assistant", content: this.description } }],
        usage: { prompt_tokens: 1700, completion_tokens: 40 },
      };
    // Anthropic models called by name take the system prompt apart from the messages.
    const messages = b.messages as { role: string; content: string }[];
    return this.chat(
      workload,
      typeof b.system === "string"
        ? [{ role: "system", content: b.system }, ...messages]
        : messages,
    );
  };

  /** A Workers AI binding for code that calls `env.AI.run` directly. */
  binding = {
    run: (
      model: string,
      body: unknown,
      options?: { gateway?: { metadata?: { workload?: string } } },
    ) => this.runner(model, body, (options?.gateway?.metadata?.workload ?? "summarise") as never),
    /** AI Gateway's Web Search API: the provider in place of a model, a `Response` back. */
    websearch: async (
      request: { query: string; provider?: string; limit?: number },
      params?: { extraHeaders?: Record<string, string> },
    ) => {
      this.webSearchHeaders = params?.extraHeaders;
      const { query, limit } = request;
      const reply = await this.runner(request.provider ?? "ceramic", { query, limit }, "websearch");
      if (this.webSearchStatus !== 200)
        return new Response(JSON.stringify({ error: "provider error" }), {
          status: this.webSearchStatus,
        });
      return Response.json(reply);
    },
  };

  /**
   * What a web search returns: a recorded reply in the Web Search API's shape (its documented
   * fields), and the status the gateway answers with.
   */
  webResults: unknown = websearchReply;
  webSearchStatus = 200;
  /** The headers the last web search was made with. */
  webSearchHeaders: Record<string, string> | undefined;

  callsFor(workload: string): Call[] {
    return this.calls.filter((c) => c.workload === workload);
  }

  /**
   * The summaries asked for: of the two calls a summary takes (decision 1003), the first, which
   * is given the item's text. The second is given that answer and the owner's context.
   */
  summaries(): Call[] {
    return this.callsFor("summarise").filter(
      (c) => !/Key points:|one short question/.test(JSON.stringify(c.body)),
    );
  }

  private answerFor(name: string): RawAnswer | undefined {
    return this.answers[name] ?? this.answers[name.replace(/\d+$/, "")];
  }

  private decide(body: Record<string, unknown>) {
    const questions = body.questions as Record<string, { type: string; criteria?: unknown }>;
    const answers: Record<string, RawAnswer> = {};
    for (const [name, q] of Object.entries(questions)) {
      const override = this.answerFor(name);
      if (override) answers[name] = override;
      else if (q.type === "noul") answers[name] = { noul: 0.95 };
      else if (q.type === "choice") {
        const keys = Object.keys(q.criteria as Record<string, string>);
        answers[name] = { choice: keys[0], confidence: 0.95, probabilities: {} };
      } else answers[name] = { score: 3, confidence: 0.9, probabilities: {} };
    }
    return { answers, usage: { total_input_tokens: 400, total_output_tokens: 0 } };
  }

  private chat(workload: string, messages: { role: string; content: string }[]) {
    const system = messages[0]?.content ?? "";
    const user = messages.at(-1)?.content ?? "";
    let content: string;
    if (system.includes("bounded questions")) {
      // An escalation from the cascade: answer every question asked, confidently.
      const names = [
        ...user.matchAll(/^- (\w+) \(answer (true or false|one of ([^)]*)|the index[^)]*)\)/gm),
      ];
      const reply: Record<string, unknown> = {};
      for (const [, name, kind, options] of names) {
        const answer =
          kind === "true or false"
            ? (this.escalated[name as string] ?? true)
            : options
              ? JSON.parse(options.split(", ")[0] as string)
              : 2;
        reply[name as string] = { answer, confidence: 0.9 };
      }
      content = JSON.stringify(reply);
    } else if (system.includes("one short question")) {
      const passages = [...user.matchAll(/^Passage (\d+), from/gm)].map(([, n]) => Number(n));
      content = JSON.stringify({
        questions: passages.map((passage) => ({ passage, question: this.recall(passage) })),
      });
    } else if (workload === "summarise") {
      content = `\`\`\`json\n${JSON.stringify(this.renditions)}\n\`\`\``;
    } else if (system.includes("explain links")) {
      const a = /^The highlight[^:\n]*:\n([\s\S]*?)\n\nPair /m.exec(user)?.[1] ?? "";
      const pairs = [
        ...user.matchAll(
          /^Pair (\d+), proposed relation: ([^\n]*)\nThe other text [^\n]*:\n([\s\S]*?)(?=\n\nPair |$)/gm,
        ),
      ];
      content = JSON.stringify({
        links: pairs.map(([, pair, relation, text]) => ({
          pair: Number(pair),
          keep: true,
          relation,
          explanation: "Both passages describe saving pages. They agree.",
          sourceQuote: a.slice(0, 30),
          targetQuote: (text as string).slice(0, 30),
        })),
      });
    } else if (system.includes("share one specific idea")) {
      content = JSON.stringify({ title: this.conceptTitle, description: "Keeping what you read." });
    } else if (system.includes("concept page")) {
      const passages = user.match(/^\[\d+\][^\n]*/gm) ?? [];
      content = `## Overview\n\nGenerated from ${passages.length} passages [1].\n\n${passages.map((p) => p.replace(/^\[\d+\][^:]*: /, "")).join("\n")}`;
    } else content = "OK";
    return {
      choices: [{ message: { role: "assistant", content } }],
      usage: { prompt_tokens: 1000, completion_tokens: 200 },
    };
  }

  /** What the image model says a captured image shows (`describe`). */
  description = "A diagram of a queue with three stages: snapshot, extract and enrich.";
  /** What the video model says is on screen around a captured moment. */
  moment = "A slide titled Backpressure shows a bar chart of queue depth.";

  /** What the video model says is said in a video (`watch` transcripts). */
  spoken = [
    { start: 0, end: 6, text: "Welcome to a talk about queues." },
    { start: 6, end: 14, text: "Saving should never wait for extraction to finish." },
    { start: 16, end: 25, text: "Each stage can be retried without losing earlier work." },
  ];
  /** Whether the transcript's JSON breaks after its first two segments, as a model's may (#215). */
  transcriptBreaks = false;
  /** What the visual pass says a video shows. */
  scenes = [{ start: 30, end: 75, text: "A slide titled Backpressure lists three queue metrics." }];
  /** Whether the visual pass's JSON breaks after its first scene (#519). */
  visualBreaks = false;

  private watch(body: Record<string, unknown>) {
    const prompt = JSON.stringify(body.contents);
    if (prompt.includes("on screen in this part"))
      return {
        candidates: [{ content: { parts: [{ text: this.moment }] } }],
        usageMetadata: { promptTokenCount: 3_000, candidatesTokenCount: 60 },
      };
    const reply = prompt.includes("Transcribe everything")
      ? { language: "en", segments: this.spoken }
      : { scenes: this.scenes };
    let text = JSON.stringify(reply);
    if (this.visualBreaks && "scenes" in reply) {
      const whole = JSON.stringify(reply.scenes.slice(0, 1));
      text = `{"scenes":${whole.slice(0, -1)},{"start":90,"end"`;
    }
    if (this.transcriptBreaks && "segments" in reply) {
      const whole = JSON.stringify(reply.segments.slice(0, 2));
      text = `{"language":"en","segments":${whole.slice(0, -1)},{"start":16,"end"`;
    }
    return {
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 20_000, candidatesTokenCount: 800 },
    };
  }

  /**
   * The speech model: each piece of audio is the text it "says" (tests make audio from text), as
   * cues of five seconds a sentence; the piece lasts five seconds a sentence too.
   */
  private transcribe(body: Record<string, unknown>) {
    const text = atob(body.audio as string).trim();
    const sentences = text.split(/(?<=\.)\s+/).filter(Boolean);
    const cue = (i: number) => {
      const s = String(Math.floor((i * 5) / 60)).padStart(2, "0");
      const sec = String((i * 5) % 60).padStart(2, "0");
      return `00:${s}:${sec}.000`;
    };
    const vtt = `WEBVTT\n\n${sentences.map((t, i) => `${cue(i)} --> ${cue(i + 1)}\n${t}`).join("\n\n")}\n`;
    return {
      text,
      vtt,
      transcription_info: { duration: sentences.length * 5, language: "en" },
    };
  }

  /** Answers the generative model gives to escalated yes/no questions, by name. */
  escalated: Record<string, boolean> = {};
}

/** An in-memory Vectorize index with namespaces and cosine similarity. */
export class FakeVectors {
  vectors = new Map<
    string,
    { id: string; values: number[]; namespace?: string; metadata?: unknown }
  >();

  async upsert(
    vectors: { id: string; values: number[]; namespace?: string; metadata?: unknown }[],
  ) {
    for (const v of vectors) this.vectors.set(`${v.namespace ?? ""}|${v.id}`, v);
    return { mutationId: "fake" };
  }

  async describe() {
    return { vectorCount: this.vectors.size, dimensions: 0 };
  }

  async getByIds(ids: string[]) {
    return [...this.vectors.entries()]
      .filter(([key]) => ids.includes(key.split("|")[1] as string))
      .map(([, v]) => v);
  }

  async deleteByIds(ids: string[]) {
    for (const key of [...this.vectors.keys()])
      if (ids.includes(key.split("|")[1] as string)) this.vectors.delete(key);
    return { mutationId: "fake" };
  }

  async query(values: number[], options: { topK?: number; namespace?: string }) {
    const matches = [...this.vectors.values()]
      .filter((v) => (v.namespace ?? "") === (options.namespace ?? ""))
      .map((v) => ({
        id: v.id,
        score: v.values.reduce((sum, x, i) => sum + x * (values[i] ?? 0), 0),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, options.topK ?? 5);
    return { matches, count: matches.length };
  }
}
