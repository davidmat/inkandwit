/**
 * Enrichment, organisation, links, search and usage (milestone 5). Encyclopedia pages are in
 * `./encyclopedia.ts`.
 */
import { z } from "zod";
import { Item, ItemType } from "./library";

/** Renditions of an item (decision 28). Version one kinds; more arrive without a schema change. */
export const RenditionKind = z.enum([
  "summary",
  "key_points",
  "why_it_matters",
  "transcript",
  "visual",
  "page_layout",
]);
export type RenditionKind = z.infer<typeof RenditionKind>;

export const Tag = z.object({ id: z.string(), name: z.string() });
export type Tag = z.infer<typeof Tag>;

export const Topic = z.object({ id: z.string(), name: z.string(), description: z.string() });
export type Topic = z.infer<typeof Topic>;

/** Body of `GET /items/:id/enrichment`: what enrichment produced for an item. */
export const ItemEnrichment = z.object({
  itemId: z.string(),
  summary: z.string().nullable(),
  keyPoints: z.array(z.string()),
  whyItMatters: z.string().nullable(),
  tags: z.array(Tag),
  topics: z.array(Topic),
});
export type ItemEnrichment = z.infer<typeof ItemEnrichment>;

/** Body of `GET /topics`: Topics with how many items each holds, largest first. */
export const TopicList = z.object({
  topics: z.array(Topic.extend({ items: z.number().int().nonnegative() })),
});
export type TopicList = z.infer<typeof TopicList>;

/** An entry in the relationship catalogue (decision 26). */
export const RelationType = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  definition: z.string(),
  addedBy: z.enum(["seed", "librarian"]),
  status: z.enum(["active", "retired"]),
});
export type RelationType = z.infer<typeof RelationType>;

export const LinkEndType = z.enum(["highlight", "item", "page"]);
export type LinkEndType = z.infer<typeof LinkEndType>;

/** One end of a link, with enough to show it. */
export const LinkEnd = z.object({
  type: LinkEndType,
  id: z.string(),
  /** The item a highlight is in, or the item itself. */
  itemId: z.string().nullable(),
  title: z.string().nullable(),
  /** A highlight's quote; empty for items and pages. */
  quote: z.string(),
});
export type LinkEnd = z.infer<typeof LinkEnd>;

/** A typed relationship: source relation target, explained, with the quotes it rests on. */
export const Link = z.object({
  id: z.string(),
  source: LinkEnd,
  target: LinkEnd,
  relation: z.object({ key: z.string(), name: z.string() }),
  explanation: z.string(),
  evidence: z.object({ source: z.string(), target: z.string() }),
  confidence: z.number(),
  decidedBy: z.enum(["decision", "generative", "capture"]),
  dismissed: z.boolean(),
  createdAt: z.number(),
});
export type Link = z.infer<typeof Link>;

/** Body of `GET /items/:id/links` and `GET /highlights/:id/links`: links in either direction. */
export const LinkList = z.object({ links: z.array(Link) });
export type LinkList = z.infer<typeof LinkList>;

/** Body of `PATCH /links/:id`. */
export const LinkUpdate = z.object({ dismissed: z.boolean() });
export type LinkUpdate = z.infer<typeof LinkUpdate>;

export const SearchKind = z.enum(["item", "highlight", "note", "page"]);
export type SearchKind = z.infer<typeof SearchKind>;

/** Query of `GET /search`. */
export const SearchQuery = z.object({
  q: z.string().trim().min(1).max(500),
  type: ItemType.optional(),
  topic: z.string().optional(),
  collection: z.string().optional(),
  kind: SearchKind.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type SearchQuery = z.input<typeof SearchQuery>;

export const SearchResult = z.object({
  kind: SearchKind,
  id: z.string(),
  /** The item the result is, or is in; for a source page, its item; null for other pages. */
  itemId: z.string().nullable(),
  title: z.string().nullable(),
  snippet: z.string(),
  /** A page's kind (source, Topic, concept and the rest of the catalogue); null for the rest. */
  pageKind: z.string().nullable().optional(),
  /** How it matched: by keyword, by meaning, or both. */
  matchedBy: z.array(z.enum(["keyword", "meaning"])),
  score: z.number(),
  /** The result's item is marked "do not process": its snippet must not reach a model (#244). */
  withheld: z.boolean().optional(),
});
export type SearchResult = z.infer<typeof SearchResult>;

/** Body of `GET /search`. `meaning` is false when meaning-based search was not run (budget). */
export const SearchResponse = z.object({ results: z.array(SearchResult), meaning: z.boolean() });
export type SearchResponse = z.infer<typeof SearchResponse>;

/** Body of `GET /usage`: this month's model spend against the budget. */
export const UsageSummary = z.object({
  monthStart: z.number(),
  budgetEur: z.number(),
  spentEur: z.number(),
  level: z.enum(["normal", "reduced", "essential-only"]),
  workloads: z.array(z.object({ workload: z.string(), calls: z.number(), spentEur: z.number() })),
});
export type UsageSummary = z.infer<typeof UsageSummary>;

/** Body of `GET /topics/:id`: a Topic and its items, newest first. */
export const ItemsOfTopic = z.object({ topic: Topic, items: z.array(Item) });
export type ItemsOfTopic = z.infer<typeof ItemsOfTopic>;
