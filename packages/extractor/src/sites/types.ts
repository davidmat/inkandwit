import type { Block, ItemType } from "@library/schema";

/** What a site extractor found on a page. */
export interface SiteResult {
  blocks: Block[];
  title?: string;
  /** The item type the page is, when the site decides it (a YouTube video, an X thread). */
  type?: ItemType;
  author?: string;
  /** The links the page's author shares, when the site tells them from the rest (an X thread). */
  links?: { url: string; text: string }[];
  /** When it was published, as the site writes it: `dayOf` reads it. */
  published?: string;
  /**
   * The site's content is complete even when short (a one-line post, a video with no
   * description): skip the thin-result check that would hand the page to the generic extractors.
   */
  final?: boolean;
}

/** A site-specific extractor. It runs first when it matches the URL (decision 60). */
export interface SiteExtractor {
  name: string;
  version: string;
  matches(url: URL): boolean;
  /** Returns blocks for the page, or null when the page is not one it understands. */
  extract(document: Document, url: URL): SiteResult | null;
}
