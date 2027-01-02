/** The demo library's part for its shelves, its Collections and what was deleted. */
import type { Collection, Item, ListedCollection } from "@library/schema";
import { DAY, HOUR, item, NOW } from "../make.ts";
import {
  AUDIO_ITEM,
  DRAWN_ITEM,
  MIXED_ITEM,
  SILENT_ITEM,
  UNSUMMARISED_ITEM,
} from "../reader/fixtures.ts";

export const ITEMS: Item[] = [
  item({
    id: "a1",
    title: "The bitter lesson, revisited",
    author: "Rich Sutton",
    site: "incompleteideas.net",
    url: "https://incompleteideas.net/bitter-lesson-revisited",
    progress: "in_progress",
    readingFraction: 0.42,
    createdAt: NOW - 3 * HOUR,
    touchedAt: NOW - HOUR,
  }),
  item({
    id: "v1",
    type: "video",
    title: "Building durable agents on Workers",
    author: "Cloudflare",
    site: "youtube.com",
    url: "https://www.youtube.com/watch?v=durable-vid1",
    progress: "in_progress",
    readingFraction: 0.18,
    mediaPosition: 412,
    createdAt: NOW - 9 * HOUR,
  }),
  item({
    id: "a2",
    title: "Local-first software: you own your data, in spite of the cloud",
    author: "Martin Kleppmann",
    site: "inkandswitch.com",
    createdAt: NOW - DAY,
  }),
  item({
    id: "t1",
    type: "tweet",
    title: "Thread: why every agent needs an undo button",
    author: "@simonw",
    site: "x.com",
    createdAt: NOW - 1.4 * DAY,
  }),
  item({
    id: "a3",
    title: "Designing calm technology",
    author: "Amber Case",
    site: "calmtech.com",
    progress: "finished",
    readingFraction: 1,
    createdAt: NOW - 2 * DAY,
  }),
  item({
    id: "p1",
    type: "pdf",
    title: "Attention is all you need",
    author: "Vaswani et al.",
    site: "arxiv.org",
    progress: "in_progress",
    readingFraction: 0.6,
    page: 6,
    createdAt: NOW - 3 * DAY,
  }),
  item({
    id: "e1",
    type: "epub",
    title: "A Pattern Language",
    author: "Christopher Alexander",
    site: null,
    createdAt: NOW - 5 * DAY,
  }),
  item({
    id: "q1",
    title: "Saving a page from a slow site",
    site: "slow.example",
    status: "extracting",
    enrichment: "pending",
    createdAt: NOW - 2 * 60_000,
  }),
  item({
    id: "f1",
    title: null,
    url: "https://paywalled.example/2026/the-end-of-search",
    site: "paywalled.example",
    status: "failed",
    error:
      "paywalled.example sends robots away, and ours is one. Save it with the Chrome extension, or share it from Safari on your iPhone: both send the page as you see it, signed in.",
    refused: true,
    enrichment: "skipped",
    createdAt: NOW - 6 * DAY,
  }),
  item({
    id: "r1",
    type: "repo",
    title: "cloudflare/agents",
    site: "github.com",
    url: "https://github.com/cloudflare/agents",
    shelf: "reference",
    createdAt: NOW - 4 * DAY,
  }),
  item({
    id: "r2",
    type: "tool",
    title: "Defuddle",
    site: "defuddle.md",
    url: "https://defuddle.md",
    shelf: "reference",
    createdAt: NOW - 8 * DAY,
  }),
  item({
    id: "r3",
    type: "repo",
    title: "old-org/vector-cache",
    site: "github.com",
    url: "https://github.com/old-org/vector-cache",
    shelf: "reference",
    createdAt: NOW - 40 * DAY,
  }),
  item({
    id: "s1",
    title: "Ten predictions for the browser in 2027",
    site: "browser.blog",
    shelf: "stacks",
    shelfChangedBy: "librarian",
    createdAt: NOW - 45 * DAY,
  }),
  item({
    id: "s2",
    title: "How we cut our build times by half",
    author: "Jane Doe",
    site: "eng.example.com",
    shelf: "stacks",
    shelfChangedBy: "owner",
    progress: "in_progress",
    readingFraction: 0.3,
    createdAt: NOW - 20 * DAY,
  }),
  item({
    id: "d1",
    title: "The design of everyday things, chapter 1",
    author: "Don Norman",
    site: "jnd.org",
    shelf: "done",
    progress: "finished",
    readingFraction: 1,
    shelfChangedBy: "owner",
    createdAt: NOW - 12 * DAY,
  }),
];

export const DELETED: Item[] = [
  item({
    id: "x1",
    title: "Crypto is the future of libraries",
    site: "hype.example",
    shelf: "stacks",
    updatedAt: NOW - 3 * DAY,
  }),
];

/** A shelf that takes several pages, for what only a long list shows (#870). */
export const LONG: Item[] = Array.from({ length: 180 }, (_, i) =>
  item({ id: `long-${i + 1}`, title: `Saved page ${i + 1}`, createdAt: NOW - i * HOUR }),
);

export const itemById = (id: string) =>
  [
    ...ITEMS,
    ...DELETED,
    ...LONG,
    MIXED_ITEM,
    DRAWN_ITEM,
    AUDIO_ITEM,
    SILENT_ITEM,
    UNSUMMARISED_ITEM,
  ].find((i) => i.id === id);

/** Each with how many of the demo items it holds: its page lists that many (`demo-api.ts`). */
export const COLLECTIONS: ListedCollection[] = [
  {
    id: "c1",
    name: "Agent design",
    notForPublication: false,
    createdAt: NOW - 10 * DAY,
    updatedAt: NOW - HOUR,
    itemCount: 4,
  },
  {
    id: "c2",
    name: "Talk: calm software",
    notForPublication: false,
    createdAt: NOW - 20 * DAY,
    updatedAt: NOW - 2 * DAY,
    itemCount: 2,
  },
  {
    id: "c3",
    name: "Home renovation",
    notForPublication: true,
    createdAt: NOW - 30 * DAY,
    updatedAt: NOW - 9 * DAY,
    itemCount: 1,
  },
];

/**
 * The rest of a library with more Collections than an item's details show as chips (decision
 * 835). Only the `reader-collections` screen asks for them, so every other screen keeps the
 * sidebar it has.
 */
export const MORE_COLLECTIONS: ListedCollection[] = [
  "Agents at work",
  "Compilers",
  "Databases",
  "Gardening",
  "Local-first software",
  "Queues and streams",
  "Typography",
  "Writing well",
].map((name, i) => ({
  id: `c${i + 4}`,
  name,
  notForPublication: false,
  createdAt: NOW - (40 + i) * DAY,
  updatedAt: NOW - (12 + i) * DAY,
  itemCount: (i % 4) + 1,
}));

export type CollectionT = Collection;
