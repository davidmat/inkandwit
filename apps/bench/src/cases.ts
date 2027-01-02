/**
 * The bench's datasets (docs/test-bench.md, "Datasets"): one per workload, built from the
 * repository at deploy by `scripts/datasets.ts` and served as static assets. Each dataset has a
 * version, a hash of its content, so runs on different versions are never compared.
 */
import type { LinkCandidate, LinkSource, TopicProposal } from "@library/ai";

/**
 * A bounded choice, stored as the inputs production code turns into questions, so the dataset
 * always asks exactly what enrichment and linking ask.
 */
export type DecideCase = { id: string; expected: Record<string, unknown> } & (
  | {
      kind: "enrichment";
      item: { title: string; url: string; type: string; typeSettled: boolean; text: string };
      summary: string;
      keyPoints: string[];
      tags: string[];
      /** The library's Topics: names, or names with what belongs under each. */
      topics: (string | TopicProposal)[];
      ownerTopics?: string[];
    }
  /** Whether a Topic about to be made is there already under another name (decision 1845). */
  | { kind: "topics"; proposed: TopicProposal; topics: TopicProposal[] }
  | { kind: "links"; source: LinkSource; candidates: LinkCandidate[] }
);

export interface SummariseCase {
  id: string;
  item: { title: string; url: string; type: string; text: string };
  /**
   * `recent` are titles of the member's own items, and `near` whole lines as the app writes them.
   * Both are put to the "why it matters" call as what is near.
   */
  owner: { topics: string[]; recent: string[]; near?: string[] };
  /**
   * The item's language (a BCP 47 prefix such as `fr`) and phrases a good summary mentions. Of what
   * is the member's own, the "why it matters" line names one of `ties`, and none of `untied`, which
   * have nothing to do with the item (decision 1843).
   */
  expect: { language: string; mentions: string[]; ties?: string[]; untied?: string[] };
}

export interface RepairCase {
  id: string;
  url: string;
  /** The page as the extractor sends it to the repair workload (`repairInput`). */
  html: string;
  /** Lines the Markdown must contain: headings, the first paragraph, the first line of each code block. */
  anchors: string[];
}

/** Two passages and how the second relates to the first; null when it does not. */
export interface RelateCase {
  id: string;
  a: string;
  b: string;
  relation: string | null;
  /** Other answers that are as right; null is no link. */
  accepts?: (string | null)[];
}

export interface EmbedCase {
  id: string;
  text: string;
  /** The passages that answer it; empty for a question nothing here answers. */
  relevant: string[];
}

export interface WatchCase {
  id: string;
  url: string;
  title: string;
  /** The talk's length in seconds, where it is known. */
  seconds?: number;
  mentions: string[];
}

export type TranscribeCase =
  /** A corpus paragraph read aloud by a voice from the `BENCH` configuration. */
  | { id: string; kind: "spoken"; page: string; language: string; text: string }
  /** A public recording, scored on phrases it says. */
  | { id: string; kind: "recording"; url: string; mentions: string[] };

export interface DescribeCase {
  id: string;
  page: string;
  pageTitle: string;
  imageUrl: string;
  caption: string;
  /** Words of the caption a description should use. */
  keywords: string[];
}

export interface WebSearchCase {
  id: string;
  query: string;
  /** The corpus page that answers the query, for a query that looks for one page. */
  expectUrl?: string;
  /** For a question about a subject: sites that answer it well, any two of which are enough. */
  sites?: string[];
}

export interface AgentCase {
  id: string;
  question: string;
  /** Shelf items the answer must cite; none when the shelf does not say. */
  cite: string[];
  mentions: string[];
}

export interface RecipeCase {
  id: string;
  url: string;
  /** The saved listing page the recipe is run on. */
  html: string;
  /** What the model is shown of it (`pageOutline`). */
  outline: string;
  /** Entries of the site's own feed that the page lists; none when the page holds no list. */
  known: { url: string; title: string; published: number | null }[];
  /** Whether `known` is all the page lists, with the dates it shows: a page written by hand. */
  whole: boolean;
}

export interface CaseOf {
  decide: DecideCase;
  repair: RepairCase;
  summarise: SummariseCase;
  relate: RelateCase;
  watch: WatchCase;
  transcribe: TranscribeCase;
  embed: EmbedCase;
  agent: AgentCase;
  websearch: WebSearchCase;
  describe: DescribeCase;
  recipe: RecipeCase;
}

export interface SharedOf {
  decide: null;
  repair: null;
  summarise: null;
  relate: { relationTypes: { key: string; name: string; definition: string }[] };
  watch: null;
  transcribe: null;
  embed: { documents: { id: string; text: string }[] };
  agent: { shelf: { id: string; title: string; text: string }[] };
  websearch: null;
  describe: null;
  recipe: null;
}

export type BenchWorkload = keyof CaseOf;

export interface Dataset<W extends BenchWorkload = BenchWorkload> {
  workload: W;
  /** A hash of the dataset's content. */
  version: string;
  /** A fingerprint of what is asked of a model (`asked.ts`), added when the deploy builds the set. */
  prompt?: string;
  description: string;
  shared: SharedOf[W];
  cases: CaseOf[W][];
}

/** The fewest cases a workload's dataset may have (decision 334). */
export const MIN_CASES = 20;
