/** The demo library's part for the Encyclopedia's pages and the comments on them. */
import type { EncyclopediaIndex, Item, Page, PageSummary, PageVersion } from "@library/schema";
import { itemById } from "../library/fixtures.ts";
import { DAY, HOUR, item, NOW } from "../make.ts";
import { QUOTE_1, QUOTE_2 } from "../reader/fixtures.ts";

const summary = (
  over: Partial<PageSummary> & Pick<PageSummary, "id" | "title" | "kind">,
): PageSummary => ({
  summary: "",
  status: "active",
  itemId: null,
  topicId: null,
  revision: 3,
  unreadOnly: false,
  updatedAt: NOW - 5 * HOUR,
  ...over,
});

export const PAGES: PageSummary[] = [
  summary({
    id: "pg1",
    kind: "concept",
    title: "Agent scaffolding",
    summary:
      "The tools, prompts and checks built around a model so it can act; how much of it lasts is an open question in your reading.",
  }),
  summary({
    id: "pg2",
    kind: "topic",
    title: "AI agents",
    topicId: "tp1",
    summary: "Systems that plan and act with tools: 14 items, 6 pages.",
  }),
  summary({
    id: "pg3",
    kind: "technology",
    title: "Durable Objects",
    summary: "Cloudflare's stateful compute, used for long-running agents.",
    unreadOnly: true,
  }),
  summary({
    id: "pg4",
    kind: "person",
    title: "Christopher Alexander",
    summary: "Architect whose pattern language shaped software design.",
  }),
  summary({
    id: "pg5",
    kind: "topic",
    title: "Calm technology",
    topicId: "tp3",
    summary: "Technology that informs without demanding attention.",
  }),
  summary({
    id: "pg6",
    kind: "source",
    title: "The bitter lesson, revisited",
    itemId: "a1",
    summary: "Sutton's essay, revisited for agents.",
  }),
  summary({
    id: "pg7",
    kind: "answer",
    title: "Which of my sources disagree on local-first?",
    summary: "Two sources disagree on sync.",
  }),
];

export const ENCYCLOPEDIA: EncyclopediaIndex = {
  kinds: [
    { key: "topic", name: "Topic", pages: 8 },
    { key: "concept", name: "Concept", pages: 23 },
    { key: "technology", name: "Technology", pages: 11 },
    { key: "person", name: "Person", pages: 4 },
    { key: "organisation", name: "Organisation", pages: 3 },
    { key: "answer", name: "Answer", pages: 2 },
    { key: "source", name: "Source", pages: 112 },
  ],
  topics: [
    {
      page: PAGES[1] as PageSummary,
      items: 14,
      pages: [PAGES[0] as PageSummary, PAGES[2] as PageSummary],
    },
    { page: PAGES[4] as PageSummary, items: 6, pages: [PAGES[3] as PageSummary] },
  ],
  // Each changed page once (decision 829); the first was revised five times today.
  recent: [
    {
      page: PAGES[0] as PageSummary,
      cause: "upkeep",
      causes: ["upkeep", "compile"],
      changes: 5,
      createdAt: NOW - 5 * HOUR,
    },
    {
      page: PAGES[2] as PageSummary,
      cause: "compile",
      causes: ["compile"],
      changes: 1,
      createdAt: NOW - 9 * HOUR,
    },
    {
      page: PAGES[4] as PageSummary,
      cause: "comment",
      causes: ["comment", "compile"],
      changes: 2,
      createdAt: NOW - DAY,
    },
    {
      page: PAGES[6] as PageSummary,
      cause: "chat",
      causes: ["chat"],
      changes: 1,
      createdAt: NOW - 2 * DAY,
    },
    {
      page: PAGES[3] as PageSummary,
      cause: "compile",
      causes: ["compile"],
      changes: 1,
      createdAt: NOW - 3 * DAY,
    },
    {
      page: PAGES[1] as PageSummary,
      cause: "upkeep",
      causes: ["upkeep"],
      changes: 3,
      createdAt: NOW - 5 * DAY,
    },
    {
      page: PAGES[5] as PageSummary,
      cause: "source",
      causes: [],
      changes: 0,
      createdAt: NOW - 12 * DAY,
    },
  ],
  total: 163,
};

export const PAGE: Page = {
  ...(PAGES[0] as PageSummary),
  body: "## What it is\n\nAgent scaffolding is the tools, prompts and checks built around a model so that it can act. [item:a1]\n\nSutton's essay argues that general methods that use computation win by a large margin. [highlight:h1]\n\n## Will it last\n\nThe revisit argues the scaffolding is the domain knowledge the essay warned about. [highlight:h2] You read this as the argument for keeping tools small and replaceable. [note:n1]\n\nOne thread holds that the part that lasts is the undo log that keeps people in control. [item:t1]",
  citations: [
    {
      type: "item",
      id: "a1",
      itemId: "a1",
      title: "The bitter lesson, revisited",
      quote: null,
      shelf: "reading",
      asOf: { day: "2024-11-12", basis: "published" },
      capture: null,
      passages: [
        {
          quote:
            "Scaffolding is what we build around a model: the tools, the prompts and the checks that let it act.",
          verbatim: false,
        },
      ],
    },
    {
      type: "highlight",
      id: "h1",
      itemId: "a1",
      title: "The bitter lesson, revisited",
      quote: QUOTE_1,
      shelf: "reading",
      asOf: { day: "2024-11-12", basis: "published" },
      capture: null,
    },
    {
      type: "highlight",
      id: "h2",
      itemId: "a1",
      title: "The bitter lesson, revisited",
      quote: QUOTE_2,
      shelf: "reading",
      asOf: { day: "2025-06-03", basis: "published" },
      capture: null,
    },
    {
      type: "note",
      id: "n1",
      itemId: "a1",
      title: "The bitter lesson, revisited",
      quote: "This is the argument for keeping the Librarian's tools small and replaceable.",
      shelf: "reading",
      asOf: { day: "2026-12-02", basis: "written" },
      capture: null,
    },
    {
      type: "item",
      id: "t1",
      itemId: "t1",
      title: "Thread: why every agent needs an undo button",
      quote: null,
      shelf: "reading",
      asOf: { day: "2026-11-20", basis: "saved" },
      capture: null,
      passages: [{ quote: "Every action an agent takes should be logged.", verbatim: true }],
    },
  ],
  links: [
    {
      id: "pl1",
      relation: { key: "part_of", name: "part of" },
      direction: "out",
      page: { id: "pg2", kind: "topic", title: "AI agents" },
      explanation: "A concept within the Topic.",
    },
    {
      id: "pl2",
      relation: { key: "implements", name: "implements" },
      direction: "in",
      page: { id: "pg3", kind: "technology", title: "Durable Objects" },
      explanation: "Durable Objects host long-running scaffolding.",
    },
  ],
  notes: [],
  doubts: [
    {
      sentence:
        "One thread holds that the part that lasts is the undo log that keeps people in control. [item:t1]",
      why: "wording",
    },
  ],
  comments: [
    {
      id: "cm1",
      pageId: "pg1",
      kind: "question",
      mark: null,
      quote: "the domain knowledge the essay warned about",
      anchored: true,
      start: null,
      end: null,
      author: "owner",
      origin: null,
      state: "answered",
      messages: [
        {
          id: "cmm1",
          author: "owner",
          body: "Does anything I've read argue the opposite?",
          revision: null,
          createdAt: NOW - DAY,
        },
        {
          id: "cmm2",
          author: "librarian",
          body: "Not directly. The undo thread comes closest: it argues one part of the scaffolding lasts. I added a sentence for it.",
          revision: 3,
          createdAt: NOW - DAY + HOUR,
        },
      ],
      moves: [],
      createdAt: NOW - DAY,
      updatedAt: NOW - DAY + HOUR,
    },
  ],
  revisions: [
    {
      revision: 3,
      cause: "comment",
      activityId: "ac3",
      reason: "Answering your comment: the dates were the wrong way round",
      createdAt: NOW - DAY + HOUR,
    },
    {
      revision: 2,
      cause: "compile",
      activityId: "ac2",
      reason: "A new highlight in “The bitter lesson, revisited” bears on this page",
      createdAt: NOW - 2 * DAY,
    },
    {
      revision: 1,
      cause: "compile",
      activityId: "ac1",
      reason: "Three saves of this week are about one thing",
      createdAt: NOW - 4 * DAY,
    },
  ],
  item: null,
  topicItems: [],
  mergedInto: null,
  generatedAt: NOW - DAY + HOUR,
  createdAt: NOW - 4 * DAY,
};

/** What the demo page said before its last revision, and what it says since (#1024). */
const ADDED =
  "One thread holds that the part that lasts is the undo log that keeps people in control. [item:t1]";

export const PAGE_NOW: PageVersion = {
  ...(PAGE.revisions[0] as PageVersion),
  pageId: PAGE.id,
  title: PAGE.title,
  summary: PAGE.summary,
  body: PAGE.body,
  withheld: false,
  citations: PAGE.citations,
  added: [ADDED],
  removed: [],
  current: true,
};

export const PAGE_BEFORE: PageVersion = {
  ...PAGE_NOW,
  ...(PAGE.revisions[1] as PageVersion),
  body: PAGE.body.replace(`\n\n${ADDED}`, ""),
  added: [
    "The revisit argues the scaffolding is the domain knowledge the essay warned about. [highlight:h2]",
  ],
  removed: ["Whether any of it will last is not settled in your reading. [item:a1]"],
  current: false,
};

/**
 * A long Topic page (#366): forty items filed under the Topic, and a text that cites thirty
 * sources in eight of them, with the member's own notes and a comment thread.
 */
const TOPIC_SOURCES: {
  id: string;
  title: string;
  author: string;
  site: string;
  type?: Item["type"];
  shelf: Item["shelf"];
  day: string;
  basis: "published" | "saved";
  /** The sentence that cites the item itself, then one for each passage with its quote. */
  says: string;
  passages: { say: string; quote: string; note?: boolean; id?: string }[];
}[] = [
  {
    id: "a1",
    title: "The bitter lesson, revisited",
    author: "Rich Sutton",
    site: "incompleteideas.net",
    shelf: "reading",
    day: "2024-11-12",
    basis: "published",
    says: "An agent is a model that plans, calls tools and checks its own work until a task is done.",
    passages: [
      {
        id: "h1",
        say: "Sutton's essay holds that general methods that use computation win by a large margin.",
        quote: QUOTE_1,
      },
      {
        id: "h2",
        say: "Its revisit calls the scaffolding around a model the domain knowledge the essay warned about.",
        quote: QUOTE_2,
      },
      {
        id: "n1",
        note: true,
        say: "You read this as the argument for keeping tools small and replaceable.",
        quote: "This is the argument for keeping the Librarian's tools small and replaceable.",
      },
    ],
  },
  {
    id: "t1",
    title: "Thread: why every agent needs an undo button",
    author: "@simonw",
    site: "x.com",
    type: "tweet",
    shelf: "reading",
    day: "2026-11-20",
    basis: "saved",
    says: "One thread holds that the part that lasts is the undo log that keeps people in control.",
    passages: [
      {
        say: "Every action an agent takes should be logged with enough to take it back.",
        quote: "Every action an agent takes should be logged.",
      },
      {
        say: "An agent that cannot be undone is one nobody dares to leave alone.",
        quote: "If you cannot undo it, you will not let it run while you sleep.",
      },
    ],
  },
  {
    id: "v1",
    title: "Building durable agents on Workers",
    author: "Cloudflare",
    site: "youtube.com",
    type: "video",
    shelf: "reading",
    day: "2026-10-02",
    basis: "published",
    says: "A long-running agent has to survive a restart, which Durable Objects are made for.",
    passages: [
      {
        say: "So every step is written down before it runs.",
        quote: "every step is written down before it runs",
      },
      {
        say: "Every tool call can be replayed, which asks that tools be safe to call twice.",
        quote: "every tool call can be replayed",
      },
      {
        say: "The talk reduces the design to a log and tools that are safe to repeat.",
        quote: "That is the whole trick: a log, and tools that are safe to call twice.",
      },
    ],
  },
  {
    id: "ti4",
    title: "Tool design for language models",
    author: "Hamel Husain",
    site: "hamel.dev",
    shelf: "done",
    day: "2026-06-18",
    basis: "published",
    says: "Tools are the agent's hands, and most failures start in their descriptions.",
    passages: [
      {
        say: "A tool should do one thing and say plainly what it returns.",
        quote: "One tool, one job, and a description a new colleague could follow.",
      },
      {
        say: "Errors written for the model, not for a log file, let it recover on its own.",
        quote: "Write the error for the reader that will act on it, which is the model.",
      },
      {
        say: "Fewer tools with clear names beat many that overlap.",
        quote: "Twelve clear tools beat forty that overlap.",
      },
    ],
  },
  {
    id: "ti5",
    title: "Planning is not the hard part",
    author: "Lilian Weng",
    site: "lilianweng.github.io",
    shelf: "done",
    day: "2026-03-09",
    basis: "published",
    says: "Planning turns out to be the easy half.",
    passages: [
      {
        say: "The hard half is noticing that a step did not work.",
        quote: "Models plan well and notice badly.",
      },
      {
        say: "A check after each step catches more than a longer plan does.",
        quote: "A check after every step is worth more than a better plan.",
      },
      {
        say: "Plans longer than a dozen steps are rarely followed to the end.",
        quote: "Past a dozen steps the plan is a wish.",
      },
    ],
  },
  {
    id: "ti6",
    title: "Memory for agents: notes, not transcripts",
    author: "Simon Willison",
    site: "simonwillison.net",
    shelf: "reading",
    day: "2026-09-27",
    basis: "published",
    says: "What an agent remembers between runs is better kept as notes than as transcripts.",
    passages: [
      {
        say: "Notes are written for the next run, a transcript for nobody.",
        quote: "A transcript is written for nobody.",
      },
      {
        say: "Memory that is never pruned ends up as noise the model must read around.",
        quote: "Unpruned memory is noise with a search box.",
      },
    ],
  },
  {
    id: "ti7",
    title: "Evaluating agents on real tasks",
    author: "METR",
    site: "metr.org",
    type: "pdf",
    shelf: "reference",
    day: "2026-08-14",
    basis: "published",
    says: "Benchmarks made of short puzzles say little about work that takes an afternoon.",
    passages: [
      {
        say: "The useful measure is whether the whole task was done, and at what cost.",
        quote: "Was the task done, and what did it cost?",
      },
      {
        say: "Tasks from one's own backlog make the most honest test set.",
        quote: "Your backlog is the benchmark nobody has trained on.",
      },
      {
        say: "A score that cannot fall is not measuring anything.",
        quote: "A score that cannot go down measures nothing.",
      },
    ],
  },
  {
    id: "ti8",
    title: "When to keep a person in the loop",
    author: "Amber Case",
    site: "calmtech.com",
    shelf: "stacks",
    day: "2026-05-30",
    basis: "published",
    says: "Where a step cannot be undone, a person still decides.",
    passages: [
      {
        say: "Asking too often teaches people to approve without reading.",
        quote: "Every needless prompt trains a careless yes.",
      },
      {
        say: "The request should say what will happen, and what cannot be taken back.",
        quote: "Say what will happen, and what cannot be taken back.",
      },
      {
        say: "Approval is for the step, not for everything like it afterwards.",
        quote: "One yes is for one step.",
      },
    ],
  },
];

const passageId = (source: (typeof TOPIC_SOURCES)[number], at: number) =>
  source.passages[at]?.id ?? `${source.id}-q${at + 1}`;

const TOPIC_SECTIONS: [heading: string, sources: number][] = [
  ["What they are", 2],
  ["How they are built", 4],
  ["What to watch", 2],
];

const topicBody = () => {
  const out: string[] = [];
  let next = 0;
  for (const [heading, count] of TOPIC_SECTIONS) {
    out.push(`## ${heading}`);
    for (const source of TOPIC_SOURCES.slice(next, next + count))
      out.push(
        [
          `${source.says} [item:${source.id}]`,
          ...source.passages.map(
            (passage, at) =>
              `${passage.say} [${passage.note ? "note" : "highlight"}:${passageId(source, at)}]`,
          ),
        ].join(" "),
      );
    next += count;
  }
  return out.join("\n\n");
};

const TOPIC_MORE = [
  "Agents are loops, not graphs",
  "What a tool call costs",
  "The case for small models in the loop",
  "Writing prompts that survive a model change",
  "A field guide to agent failures",
  "Sandboxes for code-writing agents",
  "Why agents need budgets",
  "Retrieval before reasoning",
  "Notes from a year of running agents in production",
  "The orchestrator and its workers",
  "Checklists beat cleverness",
  "How to read an agent's trace",
  "Durable execution, explained",
  "State machines for the impatient",
  "Model Context Protocol: an introduction",
  "What browsers owe to agents",
  "Permission prompts people actually read",
  "Long context is not memory",
  "Self-review: does it help?",
  "Agents and the Unix philosophy",
  "Talk: agents that ask for help",
  "Cost curves of tool use",
  "Idempotency for people in a hurry",
  "The trouble with autonomous browsing",
  "Queues, retries and the exactly-once illusion",
  "Designing the undo log",
  "Small tools, sharp edges",
  "When the plan is the product",
  "A taxonomy of agent memory",
  "Evaluations as unit tests",
  "ReAct: reasoning and acting in language models",
  "Toolformer: language models can teach themselves to use tools",
];

const TOPIC_SITES = ["simonwillison.net", "arxiv.org", "youtube.com", "blog.cloudflare.com"];

const TOPIC_SHELVES: Item["shelf"][] = ["done", "reading", "done", "stacks", "reference"];

/** The Topic's items, newest first: the eight the page cites, then thirty-two more. */
export const TOPIC_ITEMS: Item[] = [
  ...TOPIC_SOURCES.map((source, at) =>
    item({
      ...(itemById(source.id) ?? {}),
      id: source.id,
      title: source.title,
      author: source.author,
      site: source.site,
      type: source.type ?? "article",
      shelf: source.shelf,
      createdAt: NOW - (at + 1) * DAY,
    }),
  ),
  ...TOPIC_MORE.map((title, at) =>
    item({
      id: `ti${at + 9}`,
      title,
      site: TOPIC_SITES[at % TOPIC_SITES.length] as string,
      type: at % 4 === 1 ? "pdf" : at % 4 === 2 ? "video" : "article",
      shelf: TOPIC_SHELVES[at % TOPIC_SHELVES.length] as Item["shelf"],
      ...(at % 7 === 3 ? { progress: "in_progress" as const, readingFraction: 0.35 } : {}),
      createdAt: NOW - (at + 9) * DAY,
    }),
  ),
];

export const TOPIC_PAGE: Page = {
  ...(PAGES[1] as PageSummary),
  summary:
    "Systems that plan and act with tools. Your reading agrees on small tools and a log that can be undone, and is unsure how much of today's scaffolding will last.",
  revision: 12,
  body: topicBody(),
  citations: TOPIC_SOURCES.flatMap((source) => {
    const of = {
      itemId: source.id,
      title: source.title,
      shelf: source.shelf,
      asOf: { day: source.day, basis: source.basis },
      capture: null,
    };
    return [
      { ...of, type: "item" as const, id: source.id, quote: null },
      ...source.passages.map((passage, at) => ({
        ...of,
        type: passage.note ? ("note" as const) : ("highlight" as const),
        id: passageId(source, at),
        quote: passage.quote,
        ...(passage.note ? { asOf: { day: "2026-12-02", basis: "written" as const } } : {}),
      })),
    ];
  }),
  links: [
    {
      id: "tl1",
      relation: { key: "part_of", name: "part of" },
      direction: "in",
      page: { id: "pg1", kind: "concept", title: "Agent scaffolding" },
      explanation: "A concept within the Topic.",
    },
    {
      id: "tl2",
      relation: { key: "part_of", name: "part of" },
      direction: "in",
      page: { id: "pg3", kind: "technology", title: "Durable Objects" },
      explanation: "A technology the Topic's items build on.",
    },
    {
      id: "tl3",
      relation: { key: "related", name: "related to" },
      direction: "out",
      page: { id: "pg5", kind: "topic", title: "Calm technology" },
      explanation: "Both ask what a person should still decide.",
    },
  ],
  notes: [
    {
      id: "pn1",
      itemId: null,
      targetType: "page",
      targetId: "pg2",
      body: "For the talk: lead with the undo log, not with planning.",
      createdAt: NOW - 3 * DAY,
      updatedAt: NOW - 3 * DAY,
    },
    {
      id: "pn2",
      itemId: null,
      targetType: "page",
      targetId: "pg2",
      body: "Still missing: anything on agents working together.",
      createdAt: NOW - DAY,
      updatedAt: NOW - DAY,
    },
  ],
  comments: [
    {
      id: "tcm1",
      pageId: "pg2",
      kind: "suggestion",
      mark: null,
      quote: null,
      anchored: true,
      start: null,
      end: null,
      author: "owner",
      origin: null,
      state: "answered",
      messages: [
        {
          id: "tcmm1",
          author: "owner",
          body: "Put evaluation in a section of its own.",
          revision: null,
          createdAt: NOW - 2 * DAY,
        },
        {
          id: "tcmm2",
          author: "librarian",
          body: "Done: “What to watch” now holds the evaluation report and the piece on approval.",
          revision: 12,
          createdAt: NOW - 2 * DAY + HOUR,
        },
      ],
      moves: [],
      createdAt: NOW - 2 * DAY,
      updatedAt: NOW - 2 * DAY + HOUR,
    },
  ],
  revisions: [
    {
      revision: 12,
      cause: "comment",
      activityId: "ac3",
      reason: "Answering your comment on the page",
      createdAt: NOW - 2 * DAY + HOUR,
    },
    {
      revision: 11,
      cause: "compile",
      activityId: "ac2",
      reason: "Two saves of this week are sources for this Topic",
      createdAt: NOW - 6 * DAY,
    },
    {
      revision: 10,
      cause: "upkeep",
      activityId: "ac1",
      reason: "Two sections said the same",
      createdAt: NOW - 14 * DAY,
    },
  ],
  item: null,
  topicItems: TOPIC_ITEMS,
  mergedInto: null,
  generatedAt: NOW - 2 * DAY + HOUR,
  createdAt: NOW - 40 * DAY,
};
