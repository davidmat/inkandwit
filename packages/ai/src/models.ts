/**
 * Calling workloads. Every model call in the system goes through `Models`, which names a workload
 * alias, shapes the request for the configured protocol, reads the reply, and asks the budget
 * gate before the call and reports usage after it (docs/architecture.md, "Budget": one place).
 */

import {
  type ChatWorkload,
  chatModel,
  costMicroEur,
  type Effort,
  estimateTokens,
  pinnedProvider,
  takesEffort,
  type WorkloadConfig,
} from "./config.ts";
import { CallTimedOut } from "./deadline.ts";
import { passing } from "./fault.ts";
import { parseLooseJson } from "./json.ts";
import type { Listening, Stopped } from "./stream.ts";
import type { Priority, Workload } from "./workloads.ts";

/**
 * How a request is routed in the gateway. `provider` is the one gateway provider the request may
 * go to (`cf-aig-allowed-providers`), when configuration pins the model's author to one. With
 * `listening` the answer may be read while it is written, and ended early (`readAsWritten`); a
 * runner that cannot do so answers as always.
 */
export interface Route {
  provider?: string;
  listening?: Listening;
}

/** Sends one request to the gateway: a model name (or `dynamic/<alias>` route) and a body. */
export type Runner = (
  model: string,
  body: unknown,
  workload: Workload,
  route?: Route,
) => Promise<unknown>;

export interface Usage {
  input: number;
  output: number;
}

/** What is known of a call beside its units (decision 1803): figures only. */
export interface Call {
  /** The model that answered: the fallback's name when it did. */
  model: string;
  /** How long it took, from the request to its answer. */
  ms: number;
  /** Whether it is the workload's fallback. */
  fallback: boolean;
}

/** How an answer in words is asked for. */
interface AnswerOptions {
  /** A reply that was cut off is worth nothing, and the fallback is asked. */
  whole?: boolean | undefined;
  /** Hears which model the answer is from. */
  told?: ((call: Call) => void) | undefined;
  /** Ask the first model alone: for work the fallback has already done. */
  firstOnly?: boolean | undefined;
}

/**
 * The budget gate. `admit` decides before a call; a refused call throws `BudgetRefused` and costs
 * nothing. `record` is told what each call used, which model it was and how long it took.
 */
export interface Gate {
  admit(workload: Workload, priority: Priority): Promise<boolean>;
  record(
    workload: Workload,
    priority: Priority,
    usage: Usage,
    costMicroEur: number,
    call: Call,
  ): Promise<void>;
}

export class BudgetRefused extends Error {
  readonly workload: Workload;
  readonly priority: Priority;

  constructor(workload: Workload, priority: Priority) {
    // Words a member may come to read as a stage's error: no amount, no share (decision 840).
    super(`${priority} ${workload} calls wait for now (fair use)`);
    this.workload = workload;
    this.priority = priority;
  }
}

/** A timed piece of a transcript, in seconds. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

export interface SpeechResult {
  cues: Cue[];
  /** Length of the audio sent, when the model reports it. */
  duration: number | null;
  language: string | null;
}

/** One web search result: an address and what the provider says about it. */
export interface WebResult {
  url: string;
  title: string;
  description: string | null;
  /** When the page last changed, if the provider knows (ISO 8601, no time zone). */
  modified: string | null;
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type Question =
  | {
      type: "noul";
      instructions: string;
      criteria?: { true?: string; false?: string };
    }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };

export type Questions = Record<string, Question>;

/**
 * One answer. `value` is true or false for a yes/no question, the chosen key for a choice, and
 * the index into the criteria for a score. `confidence` is the probability of that value.
 */
export interface Answer {
  value: boolean | string | number;
  confidence: number;
  /** Outside the question (a choice not offered, a score off the scale): never used (#265). */
  invalid?: true;
}

/** What a call to the video model may be given beside the video and the prompt. */
export interface WatchOptions {
  json?: boolean;
  maxTokens?: number;
  low?: boolean;
  /** How much the model thinks first; its own default when left out. */
  thinking?: "low";
  /**
   * Only this stretch of the video, in seconds. It holds for the pictures alone: the model is
   * given the sound of the whole video, `of` seconds long (decision 1988).
   */
  clip?: { start: number; end: number; of?: number };
}

export class Models {
  private readonly config: WorkloadConfig;
  private readonly run: Runner;
  private readonly gate: Gate;
  /**
   * Model names to send chat workloads to instead of their gateway routes. Only the evaluation
   * command sets this, to score a candidate model before it goes behind a route.
   */
  private readonly chatModels: Partial<Record<Workload, string>>;

  constructor(
    config: WorkloadConfig,
    run: Runner,
    gate: Gate,
    chatModels: Partial<Record<Workload, string>> = {},
  ) {
    this.config = config;
    this.run = (model, body, workload, route) => {
      const provider = pinnedProvider(config, model);
      return run(model, body, workload, { ...route, ...(provider ? { provider } : {}) });
    };
    this.gate = gate;
    this.chatModels = chatModels;
  }

  get embeddingDimensions(): number {
    return this.config.embed.dimensions;
  }

  /** The least similarity two kept texts need to be called near, with the configured model. */
  get minSimilarity(): number {
    return this.config.embed.minSimilarity;
  }

  /** The least similarity a text needs to a search's words (decision 1980). */
  get queryMinSimilarity(): number {
    const { queryInstruction, queryMinSimilarity, minSimilarity } = this.config.embed;
    return queryInstruction ? (queryMinSimilarity ?? minSimilarity) : minSimilarity;
  }

  private async call<T>(
    workload: Workload,
    priority: Priority,
    send: () => Promise<{ result: T; usage: Usage; call: Call }>,
  ): Promise<T> {
    if (!(await this.gate.admit(workload, priority))) throw new BudgetRefused(workload, priority);
    const { result, usage, call } = await send();
    await this.book(workload, priority, usage, call);
    return result;
  }

  private book(workload: Workload, priority: Priority, usage: Usage, call: Call): Promise<void> {
    const cost = costMicroEur(this.config, workload, usage);
    return this.gate.record(workload, priority, usage, cost, call);
  }

  /**
   * One call to a model. A fault that passes (`passing`: too many requests, a provider's 5xx) is
   * tried once more with the same model, which costs nothing, since it gave no answer (decision
   * 1802). One that outlasted its deadline is not: it may still be on the bill, and nobody will
   * say for how much, so it is booked at `most`, as if it had answered in full (decision 1515).
   */
  private async ask(
    model: string,
    body: unknown,
    workload: Workload,
    priority: Priority,
    most: Usage,
    fallback = false,
    route: Route = {},
  ): Promise<{ reply: unknown; call: Call }> {
    for (let attempt = 1; ; attempt++) {
      const started = Date.now();
      const call = () => ({ model, ms: Date.now() - started, fallback });
      try {
        const reply = await this.run(model, body, workload, route);
        return { reply, call: call() };
      } catch (error) {
        if (error instanceof CallTimedOut) {
          try {
            await this.book(workload, priority, most, call());
          } catch (unbooked) {
            // What the caller is told is still that the call timed out.
            console.warn("a call that timed out was not booked", {
              workload,
              error: (unbooked as Error).name,
            });
          }
        }
        if (attempt > 1 || !passing(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, AGAIN_AFTER_MS));
      }
    }
  }

  /**
   * An answer in words, from the workload's first model or its fallback. Each answer is booked as
   * it comes, also one with no text or one `read` cannot use: it was paid for all the same (#265).
   *
   * What `read` throws on is asked of the same model once more, and then of the fallback: a model
   * that got it wrong twice is not asked a third time (decision 1802). A reply that was cut off
   * or is empty goes to the fallback at once, since the same question ends at the same limit.
   */
  private async answer<T>(
    workload: ChatWorkload,
    priority: Priority,
    body: (model: string, effort: Effort | undefined) => unknown,
    most: Usage,
    read: (text: string) => T,
    options: AnswerOptions,
  ): Promise<T> {
    if (!(await this.gate.admit(workload, priority))) throw new BudgetRefused(workload, priority);
    const configured = chatModel(this.config, workload);
    const override = this.chatModels[workload];
    const ask = async (model: string, fallback: boolean, tries: number): Promise<T> => {
      const effort = takesEffort(model) ? configured.effort : undefined;
      for (let attempt = 1; ; attempt++) {
        const { reply, call } = await this.ask(
          model,
          body(model, effort),
          workload,
          priority,
          most,
          fallback,
        );
        const text = await this.textOrCount(reply, workload, priority, most, call, options.whole);
        const usage = replyUsage(reply) ?? { input: most.input, output: estimateTokens(text) };
        await this.book(workload, priority, usage, call);
        try {
          const result = read(text);
          options.told?.(call);
          return result;
        } catch (error) {
          if (attempt >= tries) throw error;
        }
      }
    };
    try {
      return await ask(override ?? configured.model, false, 2);
    } catch (error) {
      // The fallback model set in the admin portal answers when the first one fails.
      if (override || options.firstOnly || !configured.fallback) throw error;
      return ask(configured.fallback, true, 1);
    }
  }

  /**
   * The reply's text. A reply with none (filtered, or empty) was still paid for: its tokens are
   * counted before it fails, so a fallback's answer is not the only one on the bill (#265), and
   * one that does not say its tokens is counted at `most` (#987).
   */
  private async textOrCount(
    reply: unknown,
    workload: Workload,
    priority: Priority,
    most: Usage,
    call: Call,
    whole = false,
  ) {
    try {
      if (whole && cutOff(reply)) throw new Error(CUT_OFF);
      return replyText(reply);
    } catch (error) {
      await this.book(workload, priority, replyUsage(reply) ?? most, call);
      throw error;
    }
  }

  /** Whether a call of this priority would be admitted now (without making one). */
  admits(workload: Workload, priority: Priority): Promise<boolean> {
    return this.gate.admit(workload, priority);
  }

  /**
   * A chat workload (`repair`, `summarise`, `relate`, `agent`): returns the reply's text.
   * `maxTokens` is how long the answer itself may be; room to think comes on top. `whole` is for
   * an answer that is worth nothing when it was cut off, such as JSON: it fails then, and the
   * fallback is asked.
   */
  chat(
    workload: Workload,
    messages: ChatMessage[],
    priority: Priority,
    options: AnswerOptions & { maxTokens: number },
  ): Promise<string> {
    return this.chatAs(workload, messages, priority, options, (text) => text);
  }

  private chatAs<T>(
    workload: Workload,
    messages: ChatMessage[],
    priority: Priority,
    options: AnswerOptions & { maxTokens: number },
    read: (text: string) => T,
  ): Promise<T> {
    const body = { messages, max_tokens: options.maxTokens + THINKING_ROOM };
    return this.answer(
      workload as ChatWorkload,
      priority,
      (model, effort) => providerBody(model, body, effort),
      {
        input: estimateTokens(messages.map((m) => m.content).join("\n")),
        output: options.maxTokens,
      },
      read,
      options,
    );
  }

  /**
   * A chat workload whose reply is a JSON object. `check` turns it into what the caller needs and
   * throws on one it cannot use, which is then asked for again (`answer`).
   */
  chatJson<T = unknown>(
    workload: Workload,
    messages: ChatMessage[],
    priority: Priority,
    options: {
      maxTokens: number;
      lists?: readonly string[];
      check?: (value: unknown) => T;
    } & Omit<AnswerOptions, "whole">,
  ): Promise<T> {
    const { lists, check, ...rest } = options;
    return this.chatAs(workload, messages, priority, { ...rest, whole: true }, (text) => {
      const value = parseJsonReply(text, { lists });
      return check ? check(value) : (value as T);
    });
  }

  /**
   * The `describe` workload (decision 280): a chat model that reads images describes one captured
   * image, given what is known around it. Without an image it describes from the text alone. The
   * image goes in the request shape of the configured model's provider.
   */
  describe(
    image: { mediaType: string; data: Uint8Array } | null,
    instructions: string,
    prompt: string,
    priority: Priority,
    options: { maxTokens?: number } = {},
  ): Promise<string> {
    const maxTokens = options.maxTokens ?? DESCRIBE_MAX_TOKENS;
    return this.answer(
      "describe",
      priority,
      (model, effort) =>
        imageChatBody(model, image, instructions, prompt, maxTokens + THINKING_ROOM, effort),
      {
        input: estimateTokens(instructions + prompt) + (image ? IMAGE_TOKENS : 0),
        output: maxTokens,
      },
      (text) => text.trim(),
      {},
    );
  }

  /** The `decide` workload: answers bounded questions about a case, with a probability each. */
  decide(state: string, questions: Questions, priority: Priority): Promise<Record<string, Answer>> {
    const { model, caseField } = this.config.decide;
    return this.call("decide", priority, async () => {
      const body = { [caseField]: state, questions: requestQuestions(questions, caseField) };
      type DecisionReply = {
        answers?: Record<string, RawAnswer>;
        usage?: Record<string, unknown>;
      };
      const asked = await this.ask(model, body, "decide", priority, {
        input: estimateTokens(state),
        output: 0,
      });
      const raw = asked.reply as DecisionReply & { result?: DecisionReply };
      // Google's Decisions API wraps the answers: `{ state: "Completed", result: { answers } }`.
      const reply: DecisionReply = raw?.answers ? raw : (raw?.result ?? raw);
      if (!reply?.answers)
        throw new Error(`decide returned no answers: ${JSON.stringify(raw)?.slice(0, 200)}`);
      const answers: Record<string, Answer> = {};
      for (const [name, question] of Object.entries(questions)) {
        const raw = reply.answers[name];
        if (raw) answers[name] = normaliseAnswer(question, raw);
      }
      return {
        result: answers,
        usage: { input: decisionInputTokens(reply.usage) ?? estimateTokens(state), output: 0 },
        call: asked.call,
      };
    });
  }

  /**
   * The `watch` workload: asks the video model about a public YouTube video and returns the
   * reply's text. `low` asks for low media resolution (enough for speech, cheaper per second).
   * A reply cut off at its limit is returned as it is: there is no fallback to ask, and
   * `readTimedReply` keeps its whole pieces and says that it is partial.
   */
  async watch(
    videoUrl: string,
    prompt: string,
    priority: Priority,
    options: WatchOptions = {},
  ): Promise<string> {
    return (await this.watchAsWritten(videoUrl, prompt, priority, options)).text;
  }

  /**
   * As `watch`, with the answer read while it is written where the runner can (decision 2000):
   * `stopped` says that it was ended early, because it held what was asked or its time was up.
   */
  watchAsWritten(
    videoUrl: string,
    prompt: string,
    priority: Priority,
    options: WatchOptions & { listening?: Listening } = {},
  ): Promise<{ text: string; stopped: Stopped | null }> {
    const { model } = this.config.watch;
    return this.call("watch", priority, async () => {
      const video = {
        fileData: { fileUri: videoUrl, mimeType: "video/*" },
        ...(options.clip
          ? {
              videoMetadata: {
                startOffset: `${Math.max(0, Math.floor(options.clip.start))}s`,
                endOffset: `${Math.ceil(options.clip.end)}s`,
              },
            }
          : {}),
      };
      const body = {
        contents: [{ role: "user", parts: [video, { text: prompt }] }],
        generationConfig: {
          ...(options.json ? { responseMimeType: "application/json" } : {}),
          ...(options.maxTokens ? { maxOutputTokens: options.maxTokens + THINKING_ROOM } : {}),
          ...(options.low ? { mediaResolution: "MEDIA_RESOLUTION_LOW" } : {}),
          ...(options.thinking ? { thinkingConfig: { thinkingLevel: options.thinking } } : {}),
        },
      };
      const { clip } = options;
      const seconds = clip
        ? Math.ceil(clip.end) - Math.max(0, Math.floor(clip.start))
        : VIDEO_SECONDS;
      const most = {
        input:
          estimateTokens(prompt) +
          seconds * VIDEO_TOKENS_A_SECOND[options.low ? "low" : "usual"] +
          Math.max(0, Math.ceil(clip?.of ?? 0) - seconds) * SOUND_TOKENS_A_SECOND,
        output: (options.maxTokens ?? 0) + THINKING_ROOM,
      };
      const { reply, call } = await this.ask(
        this.chatModels.watch ?? model,
        body,
        "watch",
        priority,
        most,
        false,
        options.listening ? { listening: options.listening } : {},
      );
      const text = await this.textOrCount(reply, "watch", priority, most, call);
      const stopped = (reply as { stopped?: Stopped } | null)?.stopped ?? null;
      return { result: { text, stopped }, usage: replyUsage(reply) ?? most, call };
    });
  }

  /**
   * One small call to a workload's model, in the shape the workload sends (#989): it throws what
   * the model, or the gateway in front of it, answers with when it cannot be called so. What a
   * chat or video model writes back is not looked at, and a video model is given no video, since
   * the smallest one costs more than everything else here together.
   */
  async trial(workload: Workload, priority: Priority = "essential"): Promise<void> {
    if (workload === "decide") {
      const instructions = "Is the sky blue on a clear day?";
      await this.decide("The sky is blue.", { sky: { type: "noul", instructions } }, priority);
      return;
    }
    if (workload === "embed") {
      await this.embed(["A trial."], priority);
      return;
    }
    if (workload === "websearch") {
      await this.webSearch("public library", priority, { limit: 1 });
      return;
    }
    const words = "Reply with the word yes.";
    const limit = 16 + THINKING_ROOM;
    const chat = chatModel(this.config, workload as ChatWorkload);
    const requests: [model: string, body: unknown, fallback: boolean][] =
      workload === "watch"
        ? [
            [
              this.config.watch.model,
              {
                contents: [{ role: "user", parts: [{ text: words }] }],
                generationConfig: { maxOutputTokens: limit },
              },
              false,
            ],
          ]
        : workload === "transcribe"
          ? [[this.config.transcribe.model, { audio: base64(silence()) }, false]]
          : [chat.model, ...(chat.fallback ? [chat.fallback] : [])].map((model, i) => [
              model,
              providerBody(
                model,
                { messages: [{ role: "user", content: words }], max_tokens: limit },
                takesEffort(model) ? chat.effort : undefined,
              ),
              i > 0,
            ]);
    for (const [model, body, fallback] of requests) {
      const most = workload === "transcribe" ? { input: 1, output: 0 } : { input: 20, output: 16 };
      const { reply, call } = await this.ask(model, body, workload, priority, most, fallback);
      await this.book(workload, priority, replyUsage(reply) ?? most, call);
    }
  }

  /** Bytes of audio the speech model takes in one request. */
  get transcribeChunkBytes(): number {
    return this.config.transcribe.chunkBytes;
  }

  /**
   * The `transcribe` workload: speech to text for one piece of audio (at most
   * `transcribeChunkBytes`). Returns timed cues, times in seconds from the piece's start, and the
   * piece's duration when the model reports it. Metered in seconds of audio.
   */
  transcribe(
    audio: Uint8Array,
    priority: Priority,
    options: { language?: string; prompt?: string } = {},
  ): Promise<SpeechResult> {
    const { model } = this.config.transcribe;
    return this.call("transcribe", priority, async () => {
      const body = {
        audio: base64(audio),
        ...(options.language ? { language: options.language } : {}),
        ...(options.prompt ? { initial_prompt: options.prompt } : {}),
      };
      const asked = await this.ask(
        this.chatModels.transcribe ?? model,
        body,
        "transcribe",
        priority,
        { input: Math.ceil(audio.byteLength / AUDIO_BYTES_A_SECOND), output: 0 },
      );
      const reply = asked.reply as {
        text?: string;
        vtt?: string;
        segments?: { start?: number; end?: number; text?: string }[];
        transcription_info?: { duration?: number; language?: string };
      };
      const cues = reply?.vtt
        ? parseVtt(reply.vtt)
        : (reply?.segments ?? []).flatMap((s) =>
            typeof s.start === "number" && typeof s.end === "number" && s.text?.trim()
              ? [{ start: s.start, end: s.end, text: s.text.trim() }]
              : [],
          );
      if (!cues.length && typeof reply?.text !== "string")
        throw new Error("transcribe returned no text");
      const duration = reply.transcription_info?.duration ?? cues.at(-1)?.end ?? 0;
      return {
        result: {
          cues,
          duration: reply.transcription_info?.duration ?? null,
          language: reply.transcription_info?.language ?? null,
        },
        usage: { input: Math.ceil(duration), output: 0 },
        call: asked.call,
      };
    });
  }

  /**
   * The `websearch` workload: searches the web through AI Gateway with the configured provider and
   * returns its results, at most `limit` (and at most the configured limit). Metered per search.
   */
  webSearch(
    query: string,
    priority: Priority,
    options: { limit?: number } = {},
  ): Promise<WebResult[]> {
    const { model, limit } = this.config.websearch;
    return this.call("websearch", priority, async () => {
      const body = { query, limit: Math.min(options.limit ?? limit, limit) };
      const asked = await this.ask(model, body, "websearch", priority, { input: 1, output: 0 });
      const reply = asked.reply as {
        items?: {
          url?: unknown;
          title?: unknown;
          description?: unknown;
          lastModifiedDate?: unknown;
        }[];
      };
      if (!Array.isArray(reply?.items)) throw new Error("websearch returned no results list");
      const results: WebResult[] = [];
      for (const item of reply.items) {
        if (typeof item?.url !== "string" || !/^https?:\/\//.test(item.url)) continue;
        results.push({
          url: item.url,
          title: typeof item.title === "string" ? item.title : item.url,
          description: typeof item.description === "string" ? item.description : null,
          modified: typeof item.lastModifiedDate === "string" ? item.lastModifiedDate : null,
        });
      }
      return { result: results, usage: { input: 1, output: 0 }, call: asked.call };
    });
  }

  /**
   * The `embed` workload: one vector per text, in order. `as` says what the texts are: what is
   * kept is a document, and a search's words are a query, which some models embed apart (#988).
   */
  embed(
    texts: string[],
    priority: Priority,
    as: "document" | "query" = "document",
  ): Promise<number[][]> {
    const { model, protocol, dimensions, queryInstruction } = this.config.embed;
    return this.call("embed", priority, async () => {
      const body =
        protocol === "openai"
          ? { input: texts, dimensions }
          : as === "query" && queryInstruction
            ? { queries: texts, instruction: queryInstruction }
            : { text: texts };
      const asked = await this.ask(model, body, "embed", priority, {
        input: estimateTokens(texts.join("\n")),
        output: 0,
      });
      const reply = asked.reply as {
        data?: (number[] | { embedding: number[] })[];
        usage?: { prompt_tokens?: number; total_tokens?: number };
      };
      const vectors = (reply?.data ?? []).map((row) => (Array.isArray(row) ? row : row.embedding));
      if (vectors.length !== texts.length || vectors.some((v) => v.length !== dimensions))
        throw new Error(
          `embed returned ${vectors.length} vectors of ${vectors[0]?.length ?? 0} dimensions; expected ${texts.length} of ${dimensions}`,
        );
      const input =
        reply.usage?.prompt_tokens ?? reply.usage?.total_tokens ?? estimateTokens(texts.join("\n"));
      return { result: vectors, usage: { input, output: 0 }, call: asked.call };
    });
  }
}

/**
 * Tokens a reply may take on top of its answer. Many models think before they answer, and their
 * thinking counts against the limit: with room for the answer alone it is the answer that is cut
 * off, or never comes (decision 1018).
 */
export const THINKING_ROOM = 4_000;
/** How long a fault that passes is given before the same model is asked once more. */
const AGAIN_AFTER_MS = 500;
/** About what a mid-sized image costs. */
const IMAGE_TOKENS = 1600;
/** About what a second of video with its sound costs, by the resolution that was asked for. */
const VIDEO_TOKENS_A_SECOND = { low: 100, usual: 300 };
/** About what a second of sound costs. */
const SOUND_TOKENS_A_SECOND = 32;
/** How long a whole video is taken to be: nobody knows when no model answered. */
const VIDEO_SECONDS = 30 * 60;
/** Sound at 128 kbit/s, for how long a piece was when no model said. */
const AUDIO_BYTES_A_SECOND = 16_000;
/** Tokens the description of a picture may take. */
export const DESCRIBE_MAX_TOKENS = 400;
/** Tokens a repaired article may take: about twelve thousand words. */
export const REPAIR_MAX_TOKENS = 16_000;

/**
 * A chat request in the shape its model takes. Workers AI models and gateway routes take the
 * chat-completions shape; Anthropic models called by name take system prompts apart from the
 * messages, and need max_tokens.
 */
export function providerBody(model: string, body: unknown, effort?: Effort): unknown {
  const chat = body as { messages?: { role: string; content: string }[]; max_tokens?: number };
  if (!model.startsWith("anthropic/") || !Array.isArray(chat?.messages)) return body;
  const system = chat.messages.filter((m) => m.role === "system").map((m) => m.content);
  return {
    ...chat,
    messages: chat.messages.filter((m) => m.role !== "system"),
    ...(system.length ? { system: system.join("\n\n") } : {}),
    max_tokens: chat.max_tokens ?? 1024,
    ...(effort ? { output_config: { effort } } : {}),
  };
}

/**
 * A chat request with one image, in the shape its model takes: Anthropic's image block for
 * Anthropic models, the chat-completions `image_url` part (a data URL) for every other model.
 */
export function imageChatBody(
  model: string,
  image: { mediaType: string; data: Uint8Array } | null,
  instructions: string,
  prompt: string,
  maxTokens: number,
  effort?: Effort,
): unknown {
  if (model.startsWith("anthropic/"))
    return {
      system: instructions,
      max_tokens: maxTokens,
      ...(effort ? { output_config: { effort } } : {}),
      messages: [
        {
          role: "user",
          content: [
            ...(image
              ? [
                  {
                    type: "image",
                    source: {
                      type: "base64",
                      media_type: image.mediaType,
                      data: base64(image.data),
                    },
                  },
                ]
              : []),
            { type: "text", text: prompt },
          ],
        },
      ],
    };
  return {
    max_tokens: maxTokens,
    messages: [
      { role: "system", content: instructions },
      {
        role: "user",
        content: [
          ...(image
            ? [
                {
                  type: "image_url",
                  image_url: { url: `data:${image.mediaType};base64,${base64(image.data)}` },
                },
              ]
            : []),
          { type: "text", text: prompt },
        ],
      },
    ],
  };
}

/**
 * Questions as the configured decision model takes them. The two request shapes differ only in the
 * case's field name and in a yes/no question's criteria: `{true, false}` where the case is
 * `state`, `{true_description, false_description}` where it is `input`.
 */
export function requestQuestions(questions: Questions, caseField: "input" | "state"): Questions {
  if (caseField === "state") return questions;
  const out: Record<string, unknown> = {};
  for (const [name, q] of Object.entries(questions))
    out[name] =
      q.type === "noul" && q.criteria
        ? {
            ...q,
            criteria: { true_description: q.criteria.true, false_description: q.criteria.false },
          }
        : q;
  return out as Questions;
}

type RawAnswer = {
  noul?: number;
  choice?: string;
  score?: number;
  confidence?: number;
  probabilities?: Record<string, number> | number[];
};

export function normaliseAnswer(question: Question, raw: RawAnswer): Answer {
  if (question.type === "noul") {
    const p = typeof raw.noul === "number" ? raw.noul : 0.5;
    // A probability that is not one (NaN, infinite, outside 0..1) is no answer (#265).
    if (!Number.isFinite(p) || p < 0 || p > 1)
      return { value: false, confidence: 0, invalid: true };
    return { value: p >= 0.5, confidence: Math.max(p, 1 - p) };
  }
  // An answer outside the question (a choice not offered, a score off the scale or not a number)
  // is marked invalid with no confidence: the cascade asks again, and never keeps it as a guess
  // (#265), so callers fall back to their defaults.
  if (question.type === "choice") {
    const value = String(raw.choice ?? "");
    if (!Object.hasOwn(question.criteria, value)) return { value, confidence: 0, invalid: true };
    const probability = probabilityOf(raw.probabilities, value);
    return { value, confidence: confidenceOf(raw.confidence ?? probability) };
  }
  const score = Number(raw.score);
  if (!Number.isFinite(score)) return { value: 0, confidence: 0, invalid: true };
  const value = Math.round(score);
  if (value < 0 || value >= question.criteria.length)
    return { value: 0, confidence: 0, invalid: true };
  const probability = probabilityOf(raw.probabilities, String(value));
  return { value, confidence: confidenceOf(raw.confidence ?? probability) };
}

/** A confidence between 0 and 1; anything else counts as none. */
const confidenceOf = (value: unknown) =>
  typeof value === "number" && value >= 0 && value <= 1 ? value : 0;

function probabilityOf(
  probabilities: Record<string, number> | number[] | undefined,
  key: string,
): number | undefined {
  if (!probabilities) return undefined;
  if (Array.isArray(probabilities)) return probabilities[Number(key)];
  return probabilities[key];
}

function decisionInputTokens(usage: Record<string, unknown> | undefined): number | undefined {
  if (!usage) return undefined;
  for (const key of ["total_input_tokens", "input_tokens", "prompt_tokens"]) {
    const value = usage[key];
    if (typeof value === "number") return value;
  }
  return undefined;
}

/**
 * The text of a reply: the OpenAI chat-completion shape, Workers AI's `response`, Anthropic's
 * content blocks or Gemini's candidates.
 */
export function replyText(reply: unknown): string {
  const r = reply as {
    choices?: { message?: { content?: unknown } }[];
    response?: unknown;
    content?: { type?: string; text?: string }[];
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  const gemini = r?.candidates?.[0]?.content?.parts
    ?.filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("");
  const anthropic = Array.isArray(r?.content)
    ? r.content
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("")
    : undefined;
  const text = r?.choices?.[0]?.message?.content ?? r?.response ?? anthropic ?? gemini;
  if (typeof text !== "string" || !text.trim())
    throw new Error(cutOff(reply) ? CUT_OFF : "the model returned no text");
  return text;
}

const CUT_OFF = "the model's reply was cut off at its limit";

/** Whether a reply ended because it reached its limit, in each provider's words. */
export function cutOff(reply: unknown): boolean {
  const r = reply as {
    choices?: { finish_reason?: unknown }[];
    stop_reason?: unknown;
    candidates?: { finishReason?: unknown }[];
  };
  return (
    r?.choices?.[0]?.finish_reason === "length" ||
    r?.stop_reason === "max_tokens" ||
    r?.candidates?.[0]?.finishReason === "MAX_TOKENS"
  );
}

function replyUsage(reply: unknown): Usage | null {
  const gemini = (
    reply as {
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
      };
    }
  )?.usageMetadata;
  // Gemini bills its thinking as output too (#265).
  if (typeof gemini?.promptTokenCount === "number")
    return {
      input: gemini.promptTokenCount,
      output: (gemini.candidatesTokenCount ?? 0) + (gemini.thoughtsTokenCount ?? 0),
    };
  const usage = (
    reply as {
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        input_tokens?: number;
        output_tokens?: number;
      };
    }
  )?.usage;
  if (typeof usage?.prompt_tokens === "number")
    return { input: usage.prompt_tokens, output: usage.completion_tokens ?? 0 };
  if (typeof usage?.input_tokens === "number")
    return { input: usage.input_tokens, output: usage.output_tokens ?? 0 };
  return null;
}

/**
 * Reads a JSON object out of a model's reply, tolerating a code fence or text around it, and the
 * near-JSON a smaller model writes now and then: a missing or trailing comma, or a key the caller
 * names in `lists` repeated once per item (`parseLooseJson`, issue #205).
 */
export function parseJsonReply(
  text: string,
  options: { lists?: readonly string[] | undefined } = {},
): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("the model's reply held no JSON object");
  const json = candidate.slice(start, end + 1);
  try {
    return parseLooseJson(json, options.lists);
  } catch {
    // Not JSON even read loosely: the parser's own error says where.
    return JSON.parse(json);
  }
}

/** A second of silence as a WAV file (8 kHz, 8 bits), for a speech model's trial. */
function silence(): Uint8Array {
  const samples = 8_000;
  const wav = new Uint8Array(44 + samples).fill(128, 44);
  const view = new DataView(wav.buffer);
  const word = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) wav[at + i] = text.charCodeAt(i);
  };
  word(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, samples, true);
  view.setUint32(28, samples, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  word(36, "data");
  view.setUint32(40, samples, true);
  return wav;
}

/** Base64 of bytes, in pieces so large audio does not overflow the argument list. */
export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function vttTime(text: string): number | null {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!match) return null;
  const [, h, m, s, ms] = match;
  return (
    Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number((ms ?? "0").padEnd(3, "0")) / 1000
  );
}

/** The cues of a WebVTT (or SRT) document, with tags and entities removed from their text. */
export function parseVtt(vtt: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of vtt.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const timing = lines.findIndex((line) => line.includes("-->"));
    if (timing < 0) continue;
    const [from, rest] = (lines[timing] as string).split("-->");
    const start = vttTime(from ?? "");
    const end = vttTime((rest ?? "").trim().split(/\s+/)[0] ?? "");
    const text = lines
      .slice(timing + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, " ")
      .trim();
    if (start === null || end === null || !text) continue;
    // Rolling captions repeat the previous line; keep each line once.
    const previous = cues.at(-1);
    if (previous && text.startsWith(previous.text) && start <= previous.end) {
      const added = text.slice(previous.text.length).trim();
      if (!added) {
        previous.end = Math.max(previous.end, end);
        continue;
      }
      cues.push({ start: previous.end, end, text: added });
      continue;
    }
    cues.push({ start, end, text });
  }
  return cues;
}
