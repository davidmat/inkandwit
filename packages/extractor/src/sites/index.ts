import { arxiv } from "./arxiv";
import { github } from "./github";
import { hackerNews } from "./hacker-news";
import { mdn } from "./mdn";
import { posts } from "./posts";
import { selectorSites } from "./selectors";
import { stackOverflow } from "./stack-overflow";
import type { SiteExtractor } from "./types";
import { wikipedia } from "./wikipedia";
import { xThread } from "./x";
import { youtube } from "./youtube";

/** Site-specific extractors, added as the corpus shows a need (docs/architecture.md). */
export const siteExtractors: SiteExtractor[] = [
  wikipedia,
  xThread,
  youtube,
  mdn,
  hackerNews,
  stackOverflow,
  arxiv,
  github,
  posts,
  ...selectorSites,
];
