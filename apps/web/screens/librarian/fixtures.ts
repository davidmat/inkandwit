/** The demo library's part for Chat, the Bulletin and the activity log. */
import {
  type Activity,
  type Card,
  type ChatMessage,
  type ChatSent,
  WEBMCP_AGENT_NAME,
} from "@library/schema";
import { DAY, HOUR, NOW } from "../make.ts";
import { QUOTE_2 } from "../reader/fixtures.ts";

const card = (over: Partial<Card> & Pick<Card, "id" | "kind" | "body">): Card => ({
  origin: "automatic",
  state: "new",
  refs: [],
  actions: [],
  lines: [],
  acquisition: null,
  answer: null,
  chatMessageId: null,
  actedWith: null,
  actedAt: null,
  createdAt: NOW - 3 * HOUR,
  updatedAt: NOW - 3 * HOUR,
  ...over,
});

/** The board as it is on a second visit: the two newest cards are new, the rest were seen. */
export const CARDS: Card[] = [
  card({
    id: "k0",
    kind: "recall",
    body: "Why does the revisit expect hand-built agent scaffolding to fade?",
    refs: [
      { type: "highlight", id: "h1", label: "General methods that use more computation win out" },
      { type: "item", id: "a1", label: "The bitter lesson, revisited" },
    ],
    actions: [
      { key: "remembered", label: "I remembered" },
      { key: "forgot", label: "I forgot" },
    ],
    answer: "General methods that use more computation win out over hand-built structure.",
  }),
  card({
    id: "k1",
    kind: "contradiction",
    body: "Two of your sources disagree on whether agent scaffolding lasts. Sutton's revisit calls it temporary; the undo thread says the log is the part that stays.",
    refs: [
      {
        type: "item",
        id: "a1",
        label: "The bitter lesson, revisited",
        quote: "The scaffolding we build around agents is temporary",
      },
      {
        type: "item",
        id: "t1",
        label: "Thread: why every agent needs an undo button",
        quote: "the log is the part of an agent that stays",
      },
    ],
    actions: [
      { key: "noted", label: "Noted" },
      { key: "not_useful", label: "Not useful" },
    ],
    state: "seen",
  }),
  card({
    id: "k2",
    kind: "acquisition",
    state: "seen",
    body: "Cited in a passage you highlighted: the original 2019 essay.",
    actions: [
      // The API's own words for an Acquisition's two buttons (`actionsOf` in apps/api/src/cards.ts).
      { key: "accept", label: "Accept" },
      { key: "decline", label: "Decline" },
    ],
    acquisition: {
      id: "aq1",
      url: "http://www.incompleteideas.net/IncIdeas/BitterLesson.html",
      title: "The Bitter Lesson (2019)",
      reason: "Cited in a passage you highlighted.",
      origin: "reference",
      entryId: null,
      highlightId: "h1",
      state: "pending",
      itemId: null,
      decidedAt: null,
      createdAt: NOW - 5 * HOUR,
    },
    createdAt: NOW - 5 * HOUR,
  }),
  card({
    id: "k3",
    kind: "changes",
    state: "seen",
    body: "Housekeeping today: 4 changes.",
    lines: [
      {
        activityId: "ac10",
        summary:
          "Moved “Ten predictions for the browser in 2027” to the Archive (untouched for 31 days)",
        undone: false,
      },
      {
        activityId: "ac11",
        summary: "Revised “Agent scaffolding” with 2 new sources",
        undone: false,
      },
      { activityId: "ac12", summary: "Merged Topic “LLM agents” into “AI agents”", undone: false },
      { activityId: "ac13", summary: "Tagged 3 items “local-first”", undone: true },
    ],
    actions: [{ key: "keep", label: "Keep all" }],
    createdAt: NOW - 7 * HOUR,
  }),
  card({
    id: "k4",
    kind: "collection_suggestion",
    state: "seen",
    body: "Three items you saved this week fit “Agent design”.",
    refs: [{ type: "collection", id: "c1", label: "Agent design" }],
    actions: [{ key: "add", label: "Add to the Collection" }],
    createdAt: NOW - DAY,
  }),
];

/** A contradiction between two highlights, quoted, with the pages it is about (Bulletin round 2). */
export const QUOTED_CARD: Card = card({
  id: "k5",
  kind: "contradiction",
  body: "Sutton's revisit says building in how we think does not last; the harness post credits reliability to human-designed rules. The pages treat them as compatible.",
  refs: [
    { type: "page", id: "pg1", label: "Agent scaffolding" },
    { type: "page", id: "pg2", label: "Investing in the agent's environment" },
    {
      type: "highlight",
      id: "h1",
      label: "Building in how we think we think does not work in the long run",
      quote: "Building in how we think we think does not work in the long run",
      from: { itemId: "a1", title: "The bitter lesson, revisited" },
    },
    {
      type: "highlight",
      id: "h9",
      label:
        "To get there, some people like to call this a software factory, but I like to keep it simple: it is all about trust. Not blind trust, but investing in your agent's environment so you can trust that your agents are going to do the right thing. It took quite a lot of effort to get there, and it took six months to get to a point where I could ship thousands of pull requests.",
      quote:
        "it is all about trust. Not blind trust, but investing in your agent's environment so you can trust that your agents are going to do the right thing",
      from: { itemId: "v1", title: "Building durable agents on Workers" },
    },
  ],
  actions: [
    { key: "noted", label: "Noted" },
    { key: "not_useful", label: "Not useful" },
  ],
  createdAt: NOW - 2 * HOUR,
});

/** Cards that left the board, one of each ending (Bulletin round 2). */
export const PAST_CARDS: Card[] = [
  card({
    ...CARDS[2],
    id: "p1",
    state: "acted",
    actedWith: "accept",
    actedAt: NOW - HOUR,
  } as Card),
  card({
    id: "p2",
    kind: "acquisition",
    body: "Gas Town, the orchestration Huntley argues against, is described nowhere in your library.",
    acquisition: {
      ...(CARDS[2]?.acquisition as NonNullable<Card["acquisition"]>),
      id: "aq2",
      title: "Welcome to Gas Town",
      url: "https://example.com/gas-town",
      state: "declined",
    },
    state: "acted",
    actedWith: "decline",
    actedAt: NOW - 2 * HOUR,
  }),
  card({
    ...(CARDS[1] as Card),
    id: "p3",
    state: "acted",
    actedWith: "noted",
    actedAt: NOW - 3 * HOUR,
  }),
  card({
    id: "p4",
    kind: "connection",
    body: "Your note on undo logs and the outbox essay describe the same idea.",
    refs: [
      { type: "item", id: "t1", label: "Thread: why every agent needs an undo button" },
      { type: "item", id: "a1", label: "The bitter lesson, revisited" },
    ],
    state: "dismissed",
    createdAt: NOW - 2 * DAY,
  }),
];

const msg = (
  over: Partial<ChatMessage> & Pick<ChatMessage, "id" | "author" | "body">,
): ChatMessage => ({
  authorName: null,
  outside: null,
  citations: [],
  steps: [],
  status: "done",
  replyTo: null,
  subject: null,
  cards: [],
  pageId: null,
  createdAt: NOW - 2 * HOUR,
  ...over,
});

const activity = (
  over: Partial<Activity> & Pick<Activity, "id" | "action" | "summary" | "reason">,
): Activity => ({
  role: "librarian",
  origin: null,
  targetType: "item",
  targetId: "s1",
  undoneAt: null,
  createdAt: NOW - 3 * HOUR,
  there: true,
  ...over,
});

/** What the Librarian did when asked to in Chat: under its answer, and in Activity. */
const ARCHIVED = activity({
  id: "ac20",
  action: "archive_item",
  summary: "Archived “Ten predictions for the browser in 2027”",
  reason: "“Archive the browser predictions piece”",
  origin: { via: "chat", messageId: "m3" },
  createdAt: NOW - HOUR,
});

export const CHAT: ChatMessage[] = [
  msg({
    id: "m1",
    author: "owner",
    body: "What have I read about undo for agents?",
    // The conversation began the day before, so Chat shows a day said once over its messages.
    createdAt: NOW - DAY - 2 * HOUR,
  }),
  msg({
    id: "m2",
    author: "librarian",
    replyTo: "m1",
    body: "Two sources. The undo thread argues every agent action should be logged with enough to undo it [item:t1], and your note on Sutton's revisit reads it as a case for small, replaceable tools [highlight:h2].",
    citations: [
      {
        type: "item",
        id: "t1",
        itemId: "t1",
        title: "Thread: why every agent needs an undo button",
        quote: null,
      },
      {
        type: "highlight",
        id: "h2",
        itemId: "a1",
        title: "The bitter lesson, revisited",
        quote: QUOTE_2,
      },
    ],
    outside:
      "Event sourcing is the usual name for keeping every change as a record you can replay: see the first description of it [1].\n\n| Way of keeping | What undo costs |\n|---|---|\n| Every change as a record | One step back |\n| Only the last state | A copy from before |\n\n```\nundo(change.before)\n```",
    outsideSources: [
      { title: "Event Sourcing", url: "https://martinfowler.com/eaaDev/EventSourcing.html" },
    ],
    steps: ["Searched the library for “undo agents”", "Read Agent scaffolding"],
    createdAt: NOW - DAY - 2 * HOUR + 30_000,
  }),
  msg({
    id: "m3",
    author: "owner",
    body: "Archive the browser predictions piece, I won't read it.",
    createdAt: NOW - HOUR,
  }),
  msg({
    id: "m4",
    author: "librarian",
    replyTo: "m3",
    body: "Done: “Ten predictions for the browser in 2027” is in the Archive.",
    steps: ["Archived “Ten predictions for the browser in 2027”"],
    changes: [ARCHIVED],
    createdAt: NOW - HOUR + 20_000,
  }),
  msg({
    id: "m5",
    author: "assistant",
    authorName: WEBMCP_AGENT_NAME,
    body: "Which of the owner's sources argue for keeping agent tools small?",
    createdAt: NOW - 30 * 60_000,
  }),
  msg({
    id: "m6",
    author: "librarian",
    replyTo: "m5",
    body: "Your note on Sutton's revisit reads it as a case for small, replaceable tools [highlight:h2].",
    citations: [
      {
        type: "highlight",
        id: "h2",
        itemId: "a1",
        title: "The bitter lesson, revisited",
        quote: QUOTE_2,
      },
    ],
    steps: ["Searched the library for “small agent tools”"],
    createdAt: NOW - 30 * 60_000 + 15_000,
  }),
];

/** What Send gives in the screen harness: the owner's message and an answer being written. */
/** A question the Librarian refuses, and what it says then. */
export const ASKED_WHILE_RESTING = "What did I save about sleep?";
export const RESTING = "The Librarian is resting until 1 August. Your library works as always.";
/** A question whose answer stops before its end. */
export const CUT_SHORT = "List what I have read about undo.";

/** A question whose answer stops at its length, after a run that changed a good deal. */
export const AT_LENGTH = "Tag and sum up all I have on undo.";

export function chatSent(body: string): ChatSent {
  if (body === AT_LENGTH)
    return {
      message: msg({ id: "m7", author: "owner", body, createdAt: NOW }),
      answer: msg({
        id: "m8",
        author: "librarian",
        replyTo: "m7",
        cut: true,
        body: "I tagged them all “undo”. What they say, one by one:\n\n- The undo thread: every action is logged with enough to undo it\n- The outbox essay: a change is a record before it is a fact",
        changes: ["a1", "t1", "v1", "p1", "c1", "s1"].map((id, i) =>
          activity({
            id: `ac4${i}`,
            action: "tag",
            targetId: id,
            summary: `Tagged “${["The bitter lesson, revisited", "Why every agent needs an undo button", "A talk on event logs", "A paper on operational transformation", "The outbox essay", "A field guide to sync engines"][i]}” with undo`,
            reason: "“Tag all I have on undo”",
            undoneAt: i === 1 ? NOW : null,
            createdAt: NOW + 1_000,
          }),
        ),
        createdAt: NOW + 2_000,
      }),
    };
  if (body === CUT_SHORT)
    return {
      message: msg({ id: "m7", author: "owner", body, createdAt: NOW }),
      answer: msg({
        id: "m8",
        author: "librarian",
        replyTo: "m7",
        status: "failed",
        body: "You have read four pieces about undo:\n\n- The thread on why every agent needs an undo button\n- Your note on Sutton's revisit, which reads it as a case for",
        failure: "The Librarian could not answer just now. Try again.",
        createdAt: NOW + 2_000,
      }),
    };
  return {
    message: msg({ id: "m7", author: "owner", body, createdAt: NOW }),
    answer: msg({
      id: "m8",
      author: "librarian",
      replyTo: "m7",
      status: "answering",
      body: "Your talk at the urban forestry meetup in Ghent is on",
      steps: ["Read what you told me about yourself", "Searched the library for “Ghent talk”"],
      createdAt: NOW + 2_000,
    }),
  };
}

/** Ten revisions of one page on one day, as a morning of the Encyclopedia's upkeep leaves them. */
const UPKEEP: Activity[] = [
  "What lasts",
  "Tools",
  "Planning",
  "Memory",
  "Tools",
  "What they are",
  "How they are built",
  "What to watch",
  "Memory",
  "What lasts",
].map((heading, i) =>
  activity({
    id: `ac3${i}`,
    action: "revise_page",
    targetType: "page",
    targetId: "pg1",
    summary: `Revised “Agent scaffolding” (${heading})`,
    reason:
      i % 3 === 0
        ? "A new highlight in “The bitter lesson, revisited” bears on this section"
        : "Two saves of this week are sources for this section",
    createdAt: NOW - 2 * HOUR - i * 35 * 60_000,
  }),
);

/**
 * The log of three days: an item's change among a morning of upkeep, changes by the Publicist
 * and an assistant, a source in Feeds, and one change that was undone.
 */
export const ACTIVITY: Activity[] = [
  ARCHIVED,
  ...UPKEEP.slice(0, 2),
  activity({
    id: "ac21",
    action: "revise_page",
    targetType: "page",
    targetId: "pg2",
    summary: "Revised “AI agents”",
    reason: "Answering your question on the page",
    origin: { via: "comment", commentId: "cm1", pageId: "pg2" },
    createdAt: NOW - 3 * HOUR,
  }),
  ...UPKEEP.slice(2, 6),
  activity({
    id: "ac22",
    action: "save",
    summary: "Saved “Notes on the new MCP authorization spec”",
    reason: "Asked by Claude",
    role: "assistant",
    origin: { via: "mcp", clientId: "claude", clientName: "Claude" },
    createdAt: NOW - 5 * HOUR,
  }),
  ...UPKEEP.slice(6),
  activity({
    id: "ac23",
    action: "tag",
    summary: "Tagged 3 items “local-first”",
    reason: "They share the Topic",
    // One of them was deleted since: its row leads nowhere (#926).
    there: false,
    undoneAt: NOW - 12 * HOUR,
    createdAt: NOW - 14 * HOUR,
  }),
  activity({
    id: "ac24",
    action: "subscribe",
    targetType: "source",
    targetId: "src1",
    summary: "Subscribed to “Simon Willison’s Weblog”",
    reason: "You accepted the suggestion on the Bulletin",
    createdAt: NOW - 16 * HOUR,
  }),
  activity({
    id: "ac25",
    action: "propose_pitch",
    role: "publicist",
    targetType: "pitch",
    targetId: "pt1",
    summary: "Pitched “What an undo log buys an agent”",
    reason: "Four highlights of this month make one argument",
    createdAt: NOW - 18 * HOUR,
  }),
  activity({
    id: "ac26",
    action: "move_to_stacks",
    targetId: "s2",
    summary: "Moved “A field guide to sync engines” to the Archive",
    reason: "Untouched for 31 days",
    createdAt: NOW - 2 * DAY - 2 * HOUR,
  }),
  activity({
    id: "ac27",
    action: "merge_topics",
    targetType: "topic",
    targetId: "tp1",
    summary: "Merged Topic “LLM agents” into “AI agents”",
    reason: "They hold the same items",
    createdAt: NOW - 2 * DAY - 3 * HOUR,
  }),
];
