import type { Block, ExtractorInfo, ItemType } from "@library/schema";

/** The stages, in the order they run (docs/architecture.md, "Capture and ingestion flow"). */
export const STAGES = ["site", "defuddle", "readability", "repair"] as const;
export type Stage = (typeof STAGES)[number];

/** Converts raw page HTML to Markdown with a model. Supplied by the caller (the `repair` workload). */
export type Repair = (input: { html: string; url: string }) => Promise<string>;

export interface ExtractInput {
  html: string;
  url: string;
  /** Model repair, used only when every other stage produced a thin result. */
  repair?: Repair | undefined;
  /** Limits which stages may run (for tests). */
  stages?: readonly Stage[];
}

export interface StageOutcome {
  stage: Stage;
  extractor?: ExtractorInfo;
  outcome: "skipped" | "no-match" | "thin" | "accepted" | "failed";
  quality?: number;
  /** Set when the text came from the page's data (JSON-LD) and not from its HTML (decision 1877). */
  source?: "data";
  error?: string;
}

export interface Extraction {
  blocks: Block[];
  title: string | null;
  author: string | null;
  /** The day the page says it was published (YYYY-MM-DD), when it says one (decision 327). */
  published: string | null;
  language: string | null;
  /** The item type the page turned out to be, when a site extractor decided it. */
  type: ItemType | null;
  /** The links its author shares, when a site extractor told them from the rest. */
  links?: { url: string; text: string }[];
  extractor: ExtractorInfo;
  quality: number;
  /** What each stage did, in order. */
  trace: StageOutcome[];
}
