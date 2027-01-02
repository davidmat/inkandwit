/**
 * What the admin portal sets and shows through `AdminApi` (`portal.ts`), in the shapes the API's
 * functions answer: the AI settings (decision 179), which are the model behind every workload
 * alias, chosen by an admin and laid over the defaults in the API Worker's configuration, and the
 * invites.
 */
import { z } from "zod";
import { EmailAddress, INVITE_DAYS } from "./account";

export const AI_WORKLOADS = [
  "summarise",
  "decide",
  "relate",
  "embed",
  "agent",
  "repair",
  "transcribe",
  "watch",
  "websearch",
  "describe",
  "recipe",
] as const;
export type AiWorkload = (typeof AI_WORKLOADS)[number];

export const AiModelKind = z.enum(["chat", "decision", "embedding", "video", "speech", "search"]);
export type AiModelKind = z.infer<typeof AiModelKind>;

const dollars = z.number().nonnegative().max(10_000);
const AiRates = z.object({
  input: dollars,
  output: dollars,
  /** Prompt tokens read from the provider's cache, and written to it; absent, the input price. */
  cacheRead: dollars.optional(),
  cacheWrite: dollars.optional(),
});

/**
 * US dollars per million tokens in and out (per million seconds of audio for speech, per million
 * searches for search). `above` is the price of a call whose prompt is longer than that many
 * tokens (decision 1590).
 */
export const AiPrice = AiRates.extend({
  above: AiRates.extend({ tokens: z.number().int().positive() }).optional(),
});
export type AiPrice = z.infer<typeof AiPrice>;

/** How a speech model is asked. They are `SPEECH_PROTOCOLS` in `@library/ai`, which a test holds them to. */
export const AI_SPEECH_PROTOCOLS = ["whisper", "deepgram", "xai"] as const;

const modelName = z.string().trim().min(1).max(200);

/** One workload's model setting. Which fields apply depends on `kind`. */
/** The levels, least first. They are `EFFORTS` in `@library/ai`, which a test holds them to. */
export const AI_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];
/** Whether a model takes one. */
export const aiTakesEffort = (model: string): boolean => model.startsWith("anthropic/");

export const AiSetting = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("chat"),
    model: modelName,
    fallback: modelName.optional(),
    /** How hard the model thinks, for the models that take a level (decision 1801). */
    effort: z.enum(AI_EFFORTS).optional(),
    /** The Librarian's level for a Chat answer, when it is another. */
    chatEffort: z.enum(AI_EFFORTS).optional(),
    price: AiPrice,
  }),
  z.object({
    kind: z.literal("decision"),
    model: modelName,
    caseField: z.enum(["input", "state"]),
    price: AiPrice,
  }),
  z.object({
    kind: z.literal("embedding"),
    model: modelName,
    protocol: z.enum(["workers-ai", "openai"]),
    dimensions: z.number().int().positive(),
    minSimilarity: z.number().min(-1).max(1),
    queryInstruction: z.string().min(1).max(500).optional(),
    /** A search's own floor, where a search is embedded apart (decision 1980). */
    queryMinSimilarity: z.number().min(-1).max(1).optional(),
    price: AiPrice,
  }),
  z.object({
    kind: z.literal("video"),
    model: modelName,
    protocol: z.literal("gemini"),
    price: AiPrice,
  }),
  z.object({
    kind: z.literal("speech"),
    model: modelName,
    /** How the model is asked (decision 1990); absent for Whisper. */
    protocol: z.enum(AI_SPEECH_PROTOCOLS).optional(),
    chunkBytes: z.number().int().positive().max(25_000_000),
    price: AiPrice,
  }),
  z.object({
    kind: z.literal("search"),
    /** The web search provider AI Gateway calls: `exa`, `linkup` or `ceramic`. */
    model: modelName,
    limit: z.number().int().min(1).max(10),
    price: AiPrice,
  }),
]);
export type AiSetting = z.infer<typeof AiSetting>;

/** A model's score on a workload, with the run it was measured in (#990). */
export const AiScore = z
  .object({
    /** From 0 to 1. */
    score: z.number().min(0).max(1),
    cases: z.number().int().positive(),
    /** Cases without an answer that could be used; absent for runs from before the bench. */
    failed: z.number().int().nonnegative().optional(),
    run: z.string().min(6),
    date: z.iso.date(),
    /**
     * What it was measured with, `<dataset>+<prompt>` as the bench writes it; `unrecorded` for a
     * run from before prompts had a fingerprint.
     */
    version: z.string().min(1),
    /** The level of thinking it was measured at, for a model that takes one (decision 1981). */
    effort: z.enum(AI_EFFORTS).optional(),
    /** Set by the API: the app asks something else today than this score was measured with. */
    older: z.boolean().optional(),
  })
  .strict();
export type AiScore = z.infer<typeof AiScore>;

/** A model the admin portal offers, from the catalogue in the API's configuration. */
export const AiCatalogueModel = z.object({
  model: z.string(),
  label: z.string(),
  provider: z.string(),
  kind: AiModelKind,
  price: AiPrice,
  /**
   * Measured quality per workload: the model test bench's latest run where there is one, else the
   * older evaluations (decision 400). The portal ranks a workload's models by it.
   */
  scores: z.partialRecord(z.enum(AI_WORKLOADS), AiScore).optional(),
  note: z.string().optional(),
  caseField: z.enum(["input", "state"]).optional(),
  protocol: z.enum(["workers-ai", "openai", "gemini", ...AI_SPEECH_PROTOCOLS]).optional(),
  dimensions: z.number().int().positive().optional(),
  minSimilarity: z.number().optional(),
  queryInstruction: z.string().min(1).max(500).optional(),
  queryMinSimilarity: z.number().min(-1).max(1).optional(),
  chunkBytes: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(10).optional(),
});
export type AiCatalogueModel = z.infer<typeof AiCatalogueModel>;

export const AiWorkloadState = z.object({
  workload: z.enum(AI_WORKLOADS),
  kind: AiModelKind,
  /** What is used now: the admin's setting, or the default. */
  current: AiSetting,
  /** What the Worker's configuration says; "Reset to default" returns to it. */
  default: AiSetting,
  /** When an admin last changed it, and who; null while the default is used. */
  changed: z.object({ at: z.number(), by: z.string() }).nullable(),
});
export type AiWorkloadState = z.infer<typeof AiWorkloadState>;

/** Progress of re-embedding the library after the embedding model changed, over every account. */
export const ReembedProgress = z.object({
  model: z.string(),
  done: z.number().int(),
  total: z.number().int(),
  running: z.boolean(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
});
export type ReembedProgress = z.infer<typeof ReembedProgress>;

/**
 * What trying the web search answers: one real search with the provider in use, so an
 * admin can see that its key works. `error` is the provider's or gateway's answer when it failed.
 */
export const WebSearchTrial = z.object({
  provider: z.string(),
  query: z.string(),
  ok: z.boolean(),
  results: z.array(z.object({ url: z.string(), title: z.string() })),
  error: z.string().nullable(),
});
export type WebSearchTrial = z.infer<typeof WebSearchTrial>;

/** Every workload's model, and the answer to every change of one. */
export const AiSettings = z.object({
  workloads: z.array(AiWorkloadState),
  catalogue: z.array(AiCatalogueModel),
  /** The vector index's size: an embedding model must produce vectors of this length. */
  embedDimensions: z.number().int(),
  reembed: ReembedProgress.nullable(),
});
export type AiSettings = z.infer<typeof AiSettings>;

/**
 * An invite, as the admin lists it (decision 241). The token is never stored, so a link exists
 * only in the e-mail that carries it, or, when no e-mail was sent, once in the answer that made it.
 */
export const Invite = z.object({
  id: z.string(),
  note: z.string().nullable(),
  /** The address it was made for; null for an invite made as a bare link. */
  email: z.string().nullable(),
  /** Whether it was e-mailed to that address. */
  sent: z.boolean(),
  /** The name of the account that made it; null once that account is gone. */
  invitedBy: z.string().nullable(),
  /** Its id, which a member's page is at in the portal. */
  invitedById: z.string().nullable(),
  createdAt: z.number(),
  expiresAt: z.number(),
  usedAt: z.number().nullable(),
  /** The account it created, once used. */
  usedBy: z.string().nullable(),
  usedById: z.string().nullable(),
  /** Set when it was withdrawn before it was used. */
  revoked: z.boolean(),
});
export type Invite = z.infer<typeof Invite>;

export const INVITE_MAX_DAYS = 30;

/** An admin's new invite. With an address it is e-mailed there; without, it is a link to pass on. */
export const CreateInvite = z.object({
  email: EmailAddress.optional(),
  note: z.string().trim().max(200).optional(),
  days: z.number().int().min(1).max(INVITE_MAX_DAYS).default(INVITE_DAYS),
});
export type CreateInvite = z.input<typeof CreateInvite>;

/**
 * Answer to an admin's new invite. The link is here, this once, only when no e-mail carries it:
 * the invite had no address, or the mail service did not take the message.
 */
export const CreatedInvite = z.object({ invite: Invite, link: z.string().nullable() });
export type CreatedInvite = z.infer<typeof CreatedInvite>;

/** The invites as an admin sees them, newest first. */
export const InviteList = z.object({ invites: z.array(Invite) });
export type InviteList = z.infer<typeof InviteList>;
