/**
 * Workload configuration. The `WORKLOADS` variable of the API Worker (JSON) holds the defaults: the
 * model behind every alias and its price, so calls can be metered before the gateway's own logs
 * arrive. The owner changes any of them in the admin portal; those settings are stored in D1 and
 * laid over the defaults by `applySettings`. Model identifiers live in configuration and settings,
 * never in application code (CLAUDE.md, decision 29).
 */
import { z } from "zod";
import { WORKLOAD_KIND, WORKLOADS, type Workload } from "./workloads.ts";

const Rates = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  /** Tokens read from the provider's prompt cache, and written to it. Absent: the input price. */
  cacheRead: z.number().nonnegative().optional(),
  cacheWrite: z.number().nonnegative().optional(),
});

/**
 * US dollars per million tokens (or units) in and out, as the provider lists them. `above` is what
 * the whole call costs once its prompt is longer than that many tokens (decision 1590).
 */
const Price = Rates.extend({
  above: Rates.extend({ tokens: z.number().int().positive() }).optional(),
});
export type Price = z.infer<typeof Price>;

const DecisionModel = z.object({
  model: z.string().min(1),
  /**
   * The request field that carries the case: Google's Decisions API calls it `input`, the
   * SystemOne API (spoken by other decision models) calls it `state`.
   */
  caseField: z.enum(["input", "state"]),
});

/** What an embedding model's own card tells it about a search, where it embeds one apart (#988). */
export const QUERY_INSTRUCTION =
  "Given a web search query, retrieve relevant passages that answer the query";

const EmbeddingModel = z.object({
  model: z.string().min(1),
  /** Workers AI's `{ text: [] }` request, or the OpenAI-style `{ input: [], dimensions }`. */
  protocol: z.enum(["workers-ai", "openai"]),
  dimensions: z.number().int().positive(),
  /**
   * The least cosine similarity a meaning-based search match needs. Depends on the model, so it
   * is set beside it from the `embed` evaluation set.
   */
  minSimilarity: z.number().min(-1).max(1).default(0.5),
  /**
   * What a Workers AI model that embeds a search apart from what is searched is told about it
   * (#988); absent, a search is embedded as a text like any other. It moves the similarity of a
   * search to a text, so it is set together with a `queryMinSimilarity` measured with it.
   */
  queryInstruction: z.string().min(1).max(500).optional(),
  /**
   * The least similarity a search's match needs where a search is embedded apart (decision 1980).
   * Two kept texts are both documents, so what compares those still goes by `minSimilarity`.
   */
  queryMinSimilarity: z.number().min(-1).max(1).optional(),
});

/**
 * The video model behind `watch`: a Gemini model, which takes a public YouTube address as input
 * and answers in Gemini's own request and reply shape.
 */
const VideoModel = z.object({
  model: z.string().min(1),
  protocol: z.literal("gemini"),
});

/**
 * The speech-to-text model behind `transcribe`, and the shape its request and answer have
 * (`speech.ts`, decision 1990); without one it is Workers AI's Whisper.
 * Its price is per million seconds of audio, so `prices.transcribe.input` is dollars per million
 * seconds.
 */
const SpeechModel = z.object({
  model: z.string().min(1),
  protocol: z.enum(["whisper", "deepgram", "xai"]).optional(),
  /** Bytes of audio sent in one request; longer files are sent in pieces of this size. */
  chunkBytes: z.number().int().positive().default(1_048_576),
});

/**
 * The web search provider behind `websearch` (decision 186): AI Gateway's Web Search API with a
 * provider it offers (`exa`, `linkup`, `ceramic`). Its price is per million searches, so
 * `prices.websearch.input` is dollars per million searches.
 */
const SearchProvider = z.object({
  model: z.string().min(1),
  /** Most results one search returns (the gateway allows 1 to 10). */
  limit: z.number().int().min(1).max(10).default(8),
});

/** How hard a model may think, least first: Anthropic's levels (`output_config.effort`). */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Whether a model takes a level. A field a model does not know is refused by the gateway. */
export const takesEffort = (model: string): boolean => model.startsWith("anthropic/");

/**
 * The model behind a chat alias (`repair`, `summarise`, `relate`, `agent`), and for the three
 * called through `Models.chat` a model to try when the first one fails.
 */
const ChatModel = z.object({
  model: z.string().min(1),
  fallback: z.string().min(1).optional(),
  /**
   * How hard the model thinks (decision 1801), for the models that take a level (`takesEffort`).
   * Absent: the model's own default, which differs from model to model.
   */
  effort: z.enum(EFFORTS).optional(),
  /** The `agent` workload's level for a Chat answer, which a member waits for; else `effort`. */
  chatEffort: z.enum(EFFORTS).optional(),
});
type ChatModel = z.infer<typeof ChatModel>;

export const WorkloadConfig = z.object({
  /** Euros per US dollar, for the monthly budget, which is in euros (decision 32). */
  eurPerUsd: z.number().positive(),
  prices: z.record(z.enum(WORKLOADS), Price),
  decide: DecisionModel,
  embed: EmbeddingModel,
  watch: VideoModel,
  transcribe: SpeechModel,
  websearch: SearchProvider,
  /**
   * The gateway provider each third-party model author's requests must go to, by author (the part
   * of the model name before `/`), such as `{ "google": "google-ai-studio" }`. A model served by
   * several providers otherwise goes to its primary one, which may not be where the gateway holds
   * our key, and the gateway then charges its credits instead (decision 202).
   */
  providers: z.record(z.string(), z.string().min(1)).optional(),
  /** Chat aliases without a model here call the AI Gateway dynamic route named after them. */
  repair: ChatModel.optional(),
  summarise: ChatModel.optional(),
  relate: ChatModel.optional(),
  agent: ChatModel.optional(),
  /** Describes captured images (decision 280): a chat model that reads images. */
  describe: ChatModel.optional(),
  /** Writes the recipe of a feed made from a page (decision 1013). */
  recipe: ChatModel.optional(),
});
export type WorkloadConfig = z.infer<typeof WorkloadConfig>;

export function parseWorkloadConfig(text: string): WorkloadConfig {
  return WorkloadConfig.parse(JSON.parse(text));
}

/** The provider a model's requests are pinned to, if configuration names one for its author. */
export function pinnedProvider(
  config: Pick<WorkloadConfig, "providers">,
  model: string,
): string | undefined {
  const slash = model.indexOf("/");
  if (slash <= 0) return undefined;
  return config.providers?.[model.slice(0, slash)];
}

/** The gateway model name for a chat alias without a configured model: its dynamic route. */
export function chatRoute(workload: Workload): string {
  return `dynamic/${workload}`;
}

export type ChatWorkload = "repair" | "summarise" | "relate" | "agent" | "describe" | "recipe";

/** The model a chat alias calls, and its fallback if one is set. */
export function chatModel(config: WorkloadConfig, workload: ChatWorkload): ChatModel {
  return config[workload] ?? { model: chatRoute(workload) };
}

/**
 * One workload's setting as the admin portal stores it: the model, its price, and what the model's
 * request shape needs. Which fields apply depends on the workload's kind (`WORKLOAD_KIND`).
 */
export const WorkloadSetting = z.discriminatedUnion("kind", [
  ChatModel.extend({ kind: z.literal("chat"), price: Price }),
  DecisionModel.extend({ kind: z.literal("decision"), price: Price }),
  EmbeddingModel.extend({ kind: z.literal("embedding"), price: Price }),
  VideoModel.extend({ kind: z.literal("video"), price: Price }),
  SpeechModel.extend({ kind: z.literal("speech"), price: Price }),
  SearchProvider.extend({ kind: z.literal("search"), price: Price }),
]);
export type WorkloadSetting = z.infer<typeof WorkloadSetting>;

export type WorkloadSettings = Partial<Record<Workload, WorkloadSetting>>;

/** A workload's setting as the configuration gives it (the default the admin portal resets to). */
export function settingOf(config: WorkloadConfig, workload: Workload): WorkloadSetting {
  const price = config.prices[workload] ?? { input: 0, output: 0 };
  switch (WORKLOAD_KIND[workload]) {
    case "decision":
      return { kind: "decision", ...config.decide, price };
    case "embedding":
      return { kind: "embedding", ...config.embed, price };
    case "video":
      return { kind: "video", ...config.watch, price };
    case "speech":
      return { kind: "speech", ...config.transcribe, price };
    case "search":
      return { kind: "search", ...config.websearch, price };
    default:
      return { kind: "chat", ...chatModel(config, workload as ChatWorkload), price };
  }
}

/**
 * The configuration with the admin's settings laid over it. A setting whose kind does not
 * match its workload is ignored rather than trusted.
 */
export function applySettings(base: WorkloadConfig, settings: WorkloadSettings): WorkloadConfig {
  const config: WorkloadConfig = { ...base, prices: { ...base.prices } };
  for (const workload of WORKLOADS) {
    const setting = settings[workload];
    if (!setting || setting.kind !== WORKLOAD_KIND[workload]) continue;
    const { kind: _kind, price, ...model } = setting;
    config.prices[workload] = price;
    if (workload === "decide") config.decide = model as WorkloadConfig["decide"];
    else if (workload === "embed") config.embed = model as WorkloadConfig["embed"];
    else if (workload === "watch") config.watch = model as WorkloadConfig["watch"];
    else if (workload === "transcribe") config.transcribe = model as WorkloadConfig["transcribe"];
    else if (workload === "websearch") config.websearch = model as WorkloadConfig["websearch"];
    else config[workload as ChatWorkload] = model as ChatModel;
  }
  return config;
}

/**
 * Cost of a call in micro-euros, from the token counts the provider reported or estimated. `input`
 * is every token of the prompt; `cacheRead` and `cacheWrite` say how many of those were read from
 * the provider's prompt cache and written to it, which have prices of their own (decision 1590).
 */
export function costMicroEur(
  config: WorkloadConfig,
  workload: Workload,
  usage: {
    input: number;
    output: number;
    cacheRead?: number | undefined;
    cacheWrite?: number | undefined;
  },
): number {
  const price = config.prices[workload];
  if (!price) return 0;
  const rates = price.above && usage.input > price.above.tokens ? price.above : price;
  const read = usage.cacheRead ?? 0;
  const written = usage.cacheWrite ?? 0;
  const usd =
    (Math.max(0, usage.input - read - written) * rates.input +
      read * (rates.cacheRead ?? rates.input) +
      written * (rates.cacheWrite ?? rates.input) +
      usage.output * rates.output) /
    1_000_000;
  return Math.round(usd * config.eurPerUsd * 1_000_000);
}

/**
 * Sent with every model call that goes through AI Gateway (milestone 19, criterion 15; decision
 * 842): the gateway's log keeps the figures of a call (model, tokens, cost, duration, the
 * metadata the caller tags it with) and stores no text of its request or its answer.
 */
export const NO_TEXT_KEPT = { "cf-aig-collect-log-payload": "false" } as const;

/**
 * The binding's web search with the headers it takes beside the request (#418, decision 1032).
 * The Workers runtime has the second argument (`AiWebSearchParams` in workerd); the published
 * types do not name it yet. The gateway did not follow the header for a search paid with a
 * provider's own key when its log was read on 22/12/2026 (decision 1033), so its logs are off as
 * well (decision 973); the header is for the day they are turned on again.
 */
export interface WebSearchWithHeaders {
  websearch(
    request: { gatewayId: string; query: string; provider?: string; limit?: number },
    params: { extraHeaders: Record<string, string> },
  ): Promise<Response>;
}

/** A rough token count for text a provider did not count for us (about four characters a token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
