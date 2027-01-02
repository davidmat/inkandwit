/** The demo library's part for the subscriptions and their entries. */
import type { ConnectorInfo, Entry, EntryContent, Source, SourceDiscovery } from "@library/schema";
import { DAY, HOUR, NOW, p } from "../make.ts";
import { ARTICLE, poster } from "../reader/fixtures.ts";

export const SOURCES: Source[] = [
  {
    id: "src1",
    kind: "feed",
    address: "https://simonwillison.net/atom/everything/",
    title: "Simon Willison’s Weblog",
    feedTitle: "Simon Willison’s Weblog",
    folder: "Engineering",
    content: "auto",
    iconUrl: "/favicon.svg",
    siteUrl: "https://simonwillison.net",
    settings: {},
    status: "ok",
    error: null,
    lastCheckedAt: NOW - 20 * 60_000,
    nextCheckAt: NOW + 40 * 60_000,
    unreadCount: 7,
    createdAt: NOW - 30 * DAY,
    updatedAt: NOW - 20 * 60_000,
  },
  {
    id: "src2",
    kind: "feed",
    address: "https://www.inkandswitch.com/index.xml",
    title: "Ink & Switch",
    feedTitle: "Ink & Switch",
    folder: null,
    content: "auto",
    iconUrl: null,
    siteUrl: "https://www.inkandswitch.com",
    settings: {},
    status: "failing",
    error: "There is no feed at this address.",
    lastCheckedAt: NOW - 2 * HOUR,
    nextCheckAt: NOW + HOUR,
    unreadCount: 0,
    createdAt: NOW - 60 * DAY,
    updatedAt: NOW - 2 * HOUR,
  },
  {
    id: "src3",
    kind: "feed",
    address: "https://www.quantamagazine.org/feed/",
    title: "Quanta Magazine",
    feedTitle: "Quanta Magazine",
    folder: "Science",
    content: "auto",
    iconUrl: null,
    siteUrl: "https://www.quantamagazine.org",
    settings: {},
    status: "ok",
    error: null,
    lastCheckedAt: NOW - 30 * 60_000,
    nextCheckAt: NOW + 30 * 60_000,
    unreadCount: 2,
    createdAt: NOW - 20 * DAY,
    updatedAt: NOW - 30 * 60_000,
  },
  {
    id: "src4",
    kind: "feed",
    address: "https://changelog.example.org/podcast/feed",
    title: "The Changelog",
    feedTitle: "The Changelog: Software Development, Open Source",
    folder: "Engineering",
    content: "feed",
    iconUrl: null,
    siteUrl: "https://changelog.example.org",
    settings: {},
    status: "ok",
    error: null,
    lastCheckedAt: NOW - 50 * 60_000,
    nextCheckAt: NOW + 10 * 60_000,
    unreadCount: 1,
    createdAt: NOW - 10 * DAY,
    updatedAt: NOW - 50 * 60_000,
  },
];

const entry = (over: Partial<Entry> & Pick<Entry, "id" | "title">): Entry => ({
  sourceId: "src1",
  sourceTitle: "Simon Willison’s Weblog",
  readAt: null,
  contentKind: "full",
  image: null,
  url: `https://simonwillison.net/2026/Dec/${over.id}/`,
  author: "Simon Willison",
  publishedAt: NOW - 5 * HOUR,
  summary: null,
  state: "unread",
  itemId: null,
  expiresAt: NOW + 29 * DAY,
  createdAt: NOW - 5 * HOUR,
  updatedAt: NOW - 5 * HOUR,
  ...over,
});

export const ENTRIES: Entry[] = [
  entry({
    id: "en1",
    title: "Prompt injection is still unsolved",
    summary: "A year-end look at where defences stand and why tool use makes it worse.",
  }),
  entry({
    id: "en2",
    title: "Notes on the new MCP authorization spec",
    summary: "What changed in the spec and what clients need to do.",
    state: "promoted",
    publishedAt: NOW - DAY,
  }),
  entry({
    id: "en3",
    title: "A tiny SQLite trick for full-text search",
    state: "saved",
    itemId: "a2",
    readAt: NOW - DAY,
    publishedAt: NOW - 2 * DAY,
  }),
  entry({
    id: "en4",
    sourceId: "src3",
    sourceTitle: "Quanta Magazine",
    title: "Mathematicians find a new kind of tiling",
    author: "Erica Klarreich",
    summary: "A single shape that covers the plane without ever repeating, found by a hobbyist.",
    contentKind: "excerpt",
    url: "https://www.quantamagazine.org/new-tiling/",
    publishedAt: NOW - 3 * HOUR,
    createdAt: NOW - 3 * HOUR,
  }),
  entry({
    id: "en5",
    sourceId: "src3",
    sourceTitle: "Quanta Magazine",
    title: "How the brain keeps time",
    author: "Yasemin Saplakoglu",
    summary: "Neurons that fire in sequence act as a clock for memories.",
    contentKind: "excerpt",
    url: "https://www.quantamagazine.org/brain-time/",
    publishedAt: NOW - 8 * HOUR,
    createdAt: NOW - 8 * HOUR,
  }),
  entry({
    id: "en6",
    sourceId: "src4",
    sourceTitle: "The Changelog",
    title: "Episode 612: Local-first, for real this time",
    author: null,
    summary: "We talk sync engines, CRDTs and what changed this year.",
    url: "https://changelog.example.org/podcast/612",
    publishedAt: NOW - 10 * HOUR,
    createdAt: NOW - 10 * HOUR,
  }),
  entry({
    id: "en7",
    title: "Weeknotes: a quieter month",
    summary: "Mostly maintenance, a new release of the CLI, and some reading.",
    readAt: NOW - 2 * HOUR,
    publishedAt: NOW - 3 * DAY,
    createdAt: NOW - 3 * DAY,
  }),
];

/** What the open entry shows: the feed's version, or its page (decision 431). */
export function entryContent(id: string, origin: "auto" | "feed" | "page"): EntryContent {
  const found = ENTRIES.find((e) => e.id === id);
  const opening = [p(found?.summary ?? "")];
  const base: EntryContent = {
    entryId: id,
    origin: "feed",
    blocks: ARTICLE,
    words: 420,
    feed: true,
    page: "possible",
    pageError: null,
    enclosures: [],
  };
  // en4's page cannot be read: the opening stays, with the reason, under the picture its feed
  // attaches and its text does not hold.
  if (id === "en4") {
    const enclosures = [{ url: poster("A new tiling"), type: "image/svg+xml", length: null }];
    return origin === "feed"
      ? { ...base, blocks: opening, words: 14, enclosures }
      : {
          ...base,
          blocks: opening,
          words: 14,
          enclosures,
          page: "failed",
          pageError: "The page answered 403: it does not let the Library read it.",
        };
  }
  if (id === "en5") {
    return origin === "feed"
      ? { ...base, blocks: opening, words: 11 }
      : { ...base, origin: "page", page: "ready" };
  }
  if (id === "en6") {
    return {
      ...base,
      blocks: [
        p("This week we talk sync engines, CRDTs and what changed for local-first software."),
        { type: "heading", level: 2, content: [{ text: "Chapters" }] },
        {
          type: "list",
          ordered: false,
          items: [[p("00:00 Welcome")], [p("04:12 Sync engines")], [p("31:40 CRDTs in practice")]],
        },
      ],
      words: 40,
      enclosures: [
        {
          url: "https://cdn.example.org/changelog-612.mp3",
          type: "audio/mpeg",
          length: 52_000_000,
        },
        {
          url: "https://changelog.example.org/612/transcript.pdf",
          type: "application/pdf",
          length: null,
        },
      ],
    };
  }
  return base;
}

export const CONNECTORS: ConnectorInfo[] = [
  {
    kind: "feed",
    label: "Feed",
    description:
      "An RSS, Atom or JSON Feed subscription. A site's address works too: a home page, an article, a YouTube channel, a GitHub repository.",
    fields: [
      {
        name: "url",
        label: "Feed or site address",
        type: "url",
        required: true,
        placeholder: "https://example.com/feed.xml",
      },
    ],
    listFormat: { name: "OPML", accept: ".opml,.xml,text/x-opml" },
    finds: "feeds",
    makes: "feed",
  },
];

/** What a look for feeds at a site found, in the Subscribe dialog (decision 1010). */
export const DISCOVERY: SourceDiscovery = {
  problem: null,
  sources: [
    {
      settings: { url: "https://fieldnotes.example.org/feed/" },
      title: "Field Notes on Software",
      detail: "RSS",
      latest: [
        { title: "Why queues beat cron jobs", publishedAt: NOW - 2 * 3600_000 },
        {
          title:
            "What a year of keeping every deploy log taught us about the deploys we never look at",
          publishedAt: NOW - 3 * 86_400_000,
        },
        { title: "Small tools, sharp edges", publishedAt: NOW - 12 * 86_400_000 },
      ],
      self: false,
      sourceId: null,
    },
    {
      settings: { url: "https://fieldnotes.example.org/links/atom.xml" },
      title: "Field Notes: links",
      detail: "Atom",
      latest: [{ title: "SQLite as a document format", publishedAt: NOW - 86_400_000 }],
      self: false,
      sourceId: "src1",
    },
    {
      settings: { url: "https://fieldnotes.example.org/comments/feed/" },
      title: "Comments for Field Notes on Software",
      detail: "RSS",
      latest: [],
      self: false,
      sourceId: null,
    },
  ],
};

/** A feed made of a page that has none (decision 1012). */
export const MADE: SourceDiscovery = {
  problem: null,
  sources: [
    {
      settings: { url: "https://feeds.example.org/3f2a.atom" },
      title: "Notes from the engineering team",
      detail: "Made from no-feed.example.org",
      latest: [
        { title: "How we moved a queue without stopping it", publishedAt: NOW - 86_400_000 },
        { title: "Reading a flame graph", publishedAt: NOW - 9 * 86_400_000 },
        { title: "The year in incidents", publishedAt: NOW - 20 * 86_400_000 },
      ],
      self: false,
      sourceId: null,
    },
  ],
};
