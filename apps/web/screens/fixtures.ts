/**
 * The library the screens are drawn with: one owner's reading on software, AI and design.
 * Every value is typed by the contract's schemas, so a change to the API shows up here.
 */
import type {
  AccountEmail,
  Activity,
  AiSettings,
  Block,
  BlockTranscript,
  Card,
  ChatMessage,
  ChatSent,
  Collection,
  ConnectorInfo,
  DataRequest,
  Draft,
  EncyclopediaIndex,
  Entry,
  EntryContent,
  ExportPlan,
  ExtensionConnection,
  Highlight,
  Interest,
  Invite,
  Item,
  ItemEnrichment,
  ItemReport,
  JobState,
  LibrarianRunList,
  Link,
  ListedCollection,
  Membership,
  MembershipCard,
  MyInvites,
  Note,
  OwnerMemory,
  Page,
  PageSummary,
  Pitch,
  PushDevice,
  SearchResult,
  Setup,
  SignInWays,
  Source,
  SourceDiscovery,
} from "@library/schema";
import { WEBMCP_AGENT_NAME } from "@library/schema";

/** The clock the screens are drawn at (the harness fixes the browser's clock to it). */
export const NOW = Date.parse("2026-12-09T09:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function item(over: Partial<Item> & Pick<Item, "id" | "title">): Item {
  return {
    type: "article",
    url: `https://example.com/${over.id}`,
    author: null,
    publishedOn: null,
    site: "example.com",
    language: "en",
    status: "ready",
    error: null,
    shelf: "reading",
    shelfChangedAt: NOW - 2 * DAY,
    shelfChangedBy: "system",
    touchedAt: NOW - 2 * DAY,
    resurfaced: false,
    progress: "unread",
    readingOffset: null,
    readingFraction: 0,
    mediaPosition: null,
    mediaPlaces: [],
    page: null,
    triageScore: 0.6,
    notForPublication: false,
    doNotProcess: false,
    enrichment: "done",
    createdAt: NOW - 2 * DAY,
    updatedAt: NOW - 2 * DAY,
    ...over,
  };
}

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
    error: "The page answered 403 and the extension sent no copy.",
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

/** A page its member shared with the admin two days ago (Report a problem), opened since. */
export const SHARED_ITEM = "a2";
/** What was asked about the data that is kept: one that waits and one answered (decision 966). */
export const DATA_REQUESTS: DataRequest[] = [
  {
    id: "dr2",
    kind: "access",
    words: "Which of my searches are kept?",
    createdAt: NOW - 2 * DAY,
    dueAt: NOW + 29 * DAY,
    answer: null,
    answeredAt: null,
  },
  {
    id: "dr1",
    kind: "correction",
    words: "My name is spelled with one l.",
    createdAt: NOW - 40 * DAY,
    dueAt: NOW - 9 * DAY,
    answer: "It is spelled with one now, also on your card.",
    answeredAt: NOW - 38 * DAY,
  },
];

/** A library that comes in several archives (decision 965). */
export const EXPORT_PLAN: ExportPlan = {
  parts: [
    { id: "data", kind: "data", count: 0, bytes: null },
    { id: "items-1", kind: "items", count: 500, bytes: null },
    { id: "items-2", kind: "items", count: 318, bytes: null },
    { id: "files-1", kind: "files", count: 412, bytes: 498_000_000 },
    { id: "files-2", kind: "files", count: 77, bytes: 143_000_000 },
  ],
};

/** Where the extension and the connector are found, as production answers (decision 848). */
export const SETUP: Setup = {
  extensionStore: "https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop",
  connector: "https://mcp.inkandwit.app/mcp",
};

export const REPORT: ItemReport = {
  id: "rp1",
  note: "The footnotes are missing.",
  createdAt: NOW - 2 * DAY,
  until: NOW + 28 * DAY,
  openedAt: NOW - DAY,
};

export const DELETED: Item[] = [
  item({
    id: "x1",
    title: "Crypto is the future of libraries",
    site: "hype.example",
    shelf: "stacks",
    updatedAt: NOW - 3 * DAY,
  }),
];

/** An article with everything a body can play (docs/mixed-media.md); in no list, only by address. */
const MIXED_ITEM = item({
  id: "mm1",
  title: "How a riso print is made",
  author: "Ines Prado",
  site: "print.example.org",
  url: "https://print.example.org/riso",
  mediaPlaces: [{ src: "https://media.example.org/shop-talk.mp3", at: 2472 }],
  createdAt: NOW - 3 * HOUR,
});

/** An article with drawings, diagram source, an embedded post and a gist (step 4 of that page). */
const DRAWN_ITEM = item({
  id: "mm2",
  title: "How a page reaches the press",
  author: "Ines Prado",
  site: "print.example.org",
  url: "https://print.example.org/pipeline",
  createdAt: NOW - 4 * HOUR,
});

export const itemById = (id: string) =>
  [...ITEMS, ...DELETED, MIXED_ITEM, DRAWN_ITEM].find((i) => i.id === id);

const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });

const said = (start: number, text: string): Block => ({
  type: "paragraph",
  content: [{ text }],
  time: { start, end: start + 20 },
});

/** A poster drawn here, so a test asks no site for a picture. */
const poster = (words: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#2f5ae0"/><circle cx="930" cy="330" r="210" fill="#ff7fb6"/><text x="70" y="640" font-family="sans-serif" font-size="76" font-weight="800" fill="#fff">${words}</text></svg>`,
  )}`;

export const MIXED: Block[] = [
  p(
    "A riso press prints one colour at a time, through a stencil it cuts itself. Two passes that do not quite meet give the print its look, and no two sheets are the same.",
  ),
  {
    type: "video",
    src: "https://media.example.org/drum.mp4",
    poster: poster("The drum"),
    caption: [{ text: "The drum turns once for every sheet." }],
    duration: 48,
    transcript: [
      said(0, "This is the drum, with the stencil already around it."),
      said(
        14,
        "Every sheet touches it once, so the speed of the drum is the speed of the press, and ninety a minute is about as fast as thin paper will go.",
      ),
      said(36, "When the colour changes, the whole drum comes out."),
    ],
  },
  { type: "heading", level: 2, content: [{ text: "Cutting the stencil" }] },
  p("The talk below shows the whole process, from the scan to the first sheet."),
  {
    type: "video",
    src: "https://www.youtube.com/watch?v=riso-print1",
    poster: poster("The talk"),
  },
  p("Watch the second colour land beside the first:"),
  {
    type: "video",
    src: "https://media.example.org/overprint.mp4",
    poster: poster("Overprint"),
    loop: true,
  },
  { type: "heading", level: 2, content: [{ text: "What it sounds like" }] },
  {
    type: "audio",
    src: "https://media.example.org/press.mp3",
    title: "The press at ninety sheets a minute",
    caption: [{ text: "Recorded in the shop, with the lid open." }],
  },
  p("The printer tells the rest herself, over an hour and a pot of coffee:"),
  // Long enough for the app's moves, and with a place kept in it (docs/mixed-media.md, step 3).
  {
    type: "audio",
    src: "https://media.example.org/shop-talk.mp3",
    title: "An afternoon in the print shop",
    duration: 4920,
  },
  p("The playlist the printers work to:"),
  { type: "embed", url: "https://open.spotify.com/embed/playlist/1", title: "Press day" },
  p("Then the sheets dry overnight, because the ink never quite does."),
];

/** A drawing as the extractor keeps it from a page. */
const DRAWING = `data:image/svg+xml;base64,${btoa(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 200" width="520" height="200" font-family="sans-serif" font-size="16"><g fill="none" stroke="#22306e" stroke-width="2"><rect x="20" y="50" width="120" height="90"/><circle cx="260" cy="95" r="60"/><rect x="380" y="50" width="120" height="90" fill="#ffd9ea"/><path d="M140 95H200M320 95H380"/></g><g text-anchor="middle" fill="#22306e"><text x="80" y="100">Paper</text><text x="260" y="100">Drum</text><text x="440" y="100">Print</text></g></svg>`,
)}`;

export const DRAWN: Block[] = [
  p(
    "A page is scanned once for each colour. Every scan cuts one stencil, and the stencil goes around the drum.",
  ),
  {
    type: "image",
    src: DRAWING,
    alt: "Paper goes under the drum and comes out printed",
    caption: [{ text: "The way of one sheet through the press." }],
  },
  { type: "heading", level: 2, content: [{ text: "One colour or two" }] },
  p("What happens to a page depends on its colours:"),
  {
    type: "code",
    language: "mermaid",
    text: "flowchart LR\n    scan[Scan the page] --> colours{Two colours?}\n    colours -->|Yes| two[Cut two stencils]\n    colours -->|No| one[Cut one stencil]\n    two --> print[Print]\n    one --> print",
  },
  p("A diagram whose source is broken stays what its author wrote:"),
  { type: "code", language: "mermaid", text: "flowchart LR\n    scan[Scan the page" },
  { type: "heading", level: 2, content: [{ text: "What printers say" }] },
  {
    type: "quote",
    blocks: [
      p("Nobody has ever lined up two drums on the first try. The second try is where the fun is."),
      {
        type: "paragraph",
        content: [
          { text: "— Ines Prado (@inesprints) " },
          { text: "October 30, 2026", href: "https://x.com/inesprints/status/2116291909228634498" },
        ],
      },
    ],
  },
  {
    type: "embed",
    url: "https://bsky.app/profile/did:plc:abc/post/3kx",
    title: "Post on Bluesky",
  },
  { type: "heading", level: 2, content: [{ text: "The script that queues it" }] },
  {
    type: "code",
    language: "python",
    text: "def queue(page):\n    for colour in page.colours:\n        press.cut(page.scan(colour))\n    return press.print(page)",
  },
  {
    type: "embed",
    url: "https://gist.github.com/inesprado/ce8615e96a5002fbaf401678064c0ab8",
    title: "Gist by inesprado",
  },
];

/** One of its players has a transcript, one is having it made, and one offers the button. */
export const MIXED_TRANSCRIPTS: BlockTranscript[] = [
  { src: "https://media.example.org/drum.mp4", status: "done", error: null },
  { src: "https://www.youtube.com/watch?v=riso-print1", status: "pending", error: null },
  { src: "https://media.example.org/press.mp3", status: "none", error: null },
  { src: "https://media.example.org/shop-talk.mp3", status: "none", error: null },
];

/** A saved YouTube page as the extractor leaves it, with its transcript. */
export const VIDEO: Block[] = [
  {
    type: "image",
    src: "https://i.ytimg.com/vi/durable-vid1/hqdefault.jpg",
    alt: "Building durable agents on Workers",
    caption: [{ text: "Watch on YouTube", href: "https://www.youtube.com/watch?v=durable-vid1" }],
  },
  p("Video by Cloudflare"),
  p("How an agent keeps its state across restarts, and what that asks of its tools."),
  { type: "heading", level: 2, content: [{ text: "Transcript" }] },
  said(0, "Thanks for coming. Today is about agents that survive a restart."),
  said(20, "An agent that forgets what it was doing is not much of an agent."),
  said(40, "So every step is written down before it runs, and every tool call can be replayed."),
  said(60, "That is the whole trick: a log, and tools that are safe to call twice."),
];

export const ARTICLE: Block[] = [
  p(
    "Seventy years of AI research teach one big lesson: general methods that use computation are ultimately the most effective, and by a large margin.",
  ),
  p(
    "Researchers seek to leverage their human knowledge of the domain, but the only thing that matters in the long run is the leveraging of computation.",
  ),
  { type: "heading", level: 2, content: [{ text: "Search and learning" }] },
  {
    type: "paragraph",
    content: [
      { text: "The two methods that seem to scale arbitrarily in this way are " },
      { text: "search and learning", href: "https://example.org/search-and-learning" },
      {
        text: ". In computer chess, the methods that defeated the world champion were based on massive, deep search.",
      },
    ],
  },
  {
    type: "quote",
    blocks: [
      p(
        "We have to learn the bitter lesson that building in how we think we think does not work in the long run.",
      ),
    ],
  },
  p(
    "The second general point to be learned from the bitter lesson is that the actual contents of minds are tremendously, irredeemably complex; we should stop trying to find simple ways to think about the contents of minds.",
  ),
  {
    type: "code",
    language: "python",
    text: "def search(state, depth):\n    if depth == 0:\n        return evaluate(state)\n    return max(search(s, depth - 1) for s in moves(state))",
  },
  { type: "heading", level: 2, content: [{ text: "What changed since 2019" }] },
  p(
    "Five years on, the lesson reads differently. Agents that plan with tools are search again, and the scaffolding we build around models is the domain knowledge the essay warned about.",
  ),
  p(
    "The question is no longer whether computation wins, but which parts of the scaffolding are temporary and which are the interface between a person and the machine.",
  ),
  // The rest makes the demo article long enough to be read in minutes, not seconds, so the
  // reader's line and "min left" have something to say (decision 828).
  { type: "heading", level: 2, content: [{ text: "Scaffolding that ages well" }] },
  p(
    "Some of what we build around a model is a crutch. A prompt that spells out how to count, a retry loop for a tool the model calls wrongly one time in five, a parser that repairs its output: each of these fixes a weakness of this year's model, and each is dead weight under next year's. Teams that kept such code found themselves removing it release after release, and the removals were the easy part. The hard part was noticing that the fix had become the bug, because nothing failed. The system only stayed worse than it could have been.",
  ),
  p(
    "Other scaffolding is not a crutch at all. A log of what the agent did and why, a way to undo it, a limit on what it may spend, a place where a person can say no: none of these make the model smarter, and none of them go away when it gets smarter. They exist because somebody has to live with the result. A stronger model makes them more important, since it is trusted with more.",
  ),
  p(
    "A fair test is to ask what the code would be for if the model were perfect. If the answer is nothing, it is temporary, and it should be written so that it is cheap to delete. If the answer is that a person would still want it, it is the interface, and it deserves the care we give to anything people use every day.",
  ),
  { type: "heading", level: 2, content: [{ text: "What the lesson does not say" }] },
  p(
    "The essay is often read as an argument against thinking. It is not. It says that knowledge built into the method stops scaling, and that knowledge found by the method does not. It says nothing against knowing what you want. Choosing the problem, deciding what counts as a good answer, and checking that you got one are all still the work of the people who build the system, and no amount of computation takes that work over by itself.",
  ),
  p(
    "It is also read as a promise that waiting is enough: do nothing clever, and the next model will solve it. Sometimes that is true. More often the team that waited has no data, no evaluation and no users when the better model arrives, while the team that built something plain and measurable can swap the model in an afternoon and see at once what improved. Being ready to use more computation is a design choice, and it has to be made early.",
  ),
  {
    type: "list",
    ordered: false,
    items: [
      [p("Keep the evaluation, whatever happens to the method.")],
      [p("Write the clever part so that it can be switched off, and switch it off now and then.")],
      [p("Spend the effort you save on the parts a person touches.")],
    ],
  },
  { type: "heading", level: 2, content: [{ text: "A library is a good place to try this" }] },
  p(
    "Take a tool that keeps what you read. The tempting design gives the machine a taxonomy: fixed categories, rules for tagging, a schema for what a summary must contain. It works on the first day and fights you from then on, because your interests do not hold still. The plainer design keeps the text, your highlights and your notes, and lets a model find the structure each time it is asked. That design gets better whenever the model does, without a migration.",
  ),
  p(
    "What stays hand-built in such a tool is exactly the second kind of scaffolding. You can see every change it made and take it back. It tells you why it suggests something, in a sentence you could disagree with. It never throws away your own words. Those are not limits on the machine. They are what makes it yours.",
  ),
  p(
    "So the revisited lesson is short. Build little into the method, and a great deal into the ways a person can see, steer and undo it. The first kind of work will be overtaken, and should be. The second kind is the product.",
  ),
];

const QUOTE_1 =
  "general methods that use computation are ultimately the most effective, and by a large margin";
const QUOTE_2 =
  "the scaffolding we build around models is the domain knowledge the essay warned about";
const offset = (quote: string) => {
  const text = ARTICLE.map((b) =>
    b.type === "paragraph" ? b.content.map((c) => ("text" in c ? c.text : "")).join("") : "",
  ).join("\n");
  return text.indexOf(quote);
};

export const HIGHLIGHTS: Highlight[] = [
  {
    id: "h1",
    itemId: "a1",
    kind: "text",
    quote: QUOTE_1,
    prefix: "Seventy years of AI research teach one big lesson: ",
    suffix: ".",
    position: { start: offset(QUOTE_1), end: offset(QUOTE_1) + QUOTE_1.length },
    time: null,
    rects: null,
    capture: null,
    createdAt: NOW - 2 * HOUR,
    updatedAt: NOW - 2 * HOUR,
  },
  {
    id: "h2",
    itemId: "a1",
    kind: "text",
    quote: QUOTE_2,
    prefix: "Agents that plan with tools are search again, and ",
    suffix: ".",
    position: { start: offset(QUOTE_2), end: offset(QUOTE_2) + QUOTE_2.length },
    time: null,
    rects: null,
    capture: null,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
  },
];

export const NOTES: Note[] = [
  {
    id: "n1",
    itemId: "a1",
    targetType: "highlight",
    targetId: "h2",
    body: "This is the argument for keeping the Librarian's tools small and replaceable.",
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
  },
];

export const ENRICHMENT: ItemEnrichment = {
  itemId: "a1",
  summary:
    "Methods that scale with computation beat hand-built knowledge, and today's agent scaffolding may be next.",
  keyPoints: [
    "Search and learning keep scaling with compute",
    "Building in how we think fails long term",
    "Agent scaffolding is the new domain knowledge",
  ],
  whyItMatters: "Questions how much of the agent design you highlighted this week will last.",
  tags: [
    { id: "tg1", name: "scaling" },
    { id: "tg2", name: "agents" },
  ],
  topics: [
    { id: "tp1", name: "AI agents", description: "Systems that plan and act with tools." },
    { id: "tp2", name: "Machine learning", description: "Learning from data." },
  ],
};

export const LINKS: Link[] = [
  {
    id: "l1",
    source: { type: "highlight", id: "h2", itemId: "a1", title: null, quote: QUOTE_2 },
    target: {
      type: "item",
      id: "t1",
      itemId: "t1",
      title: "Thread: why every agent needs an undo button",
      quote: "Every action an agent takes should be logged with enough to undo it.",
    },
    relation: { key: "extends", name: "extends" },
    explanation:
      "The thread argues the scaffolding that should last is the one that keeps people in control.",
    evidence: { source: QUOTE_2, target: "Every action an agent takes should be logged." },
    confidence: 0.82,
    decidedBy: "decision",
    dismissed: false,
    createdAt: NOW - HOUR,
  },
];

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
    { revision: 3, cause: "comment", activityId: "ac3", createdAt: NOW - DAY + HOUR },
    { revision: 2, cause: "compile", activityId: "ac2", createdAt: NOW - 2 * DAY },
    { revision: 1, cause: "compile", activityId: "ac1", createdAt: NOW - 4 * DAY },
  ],
  item: null,
  topicItems: [],
  mergedInto: null,
  generatedAt: NOW - DAY + HOUR,
  createdAt: NOW - 4 * DAY,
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
    says: "A long-running agent has to survive a restart.",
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
    { revision: 12, cause: "comment", activityId: "ac3", createdAt: NOW - 2 * DAY + HOUR },
    { revision: 11, cause: "compile", activityId: "ac2", createdAt: NOW - 6 * DAY },
    { revision: 10, cause: "upkeep", activityId: "ac1", createdAt: NOW - 14 * DAY },
  ],
  item: null,
  topicItems: TOPIC_ITEMS,
  mergedInto: null,
  generatedAt: NOW - 2 * DAY + HOUR,
  createdAt: NOW - 40 * DAY,
};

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
      { type: "item", id: "a1", label: "The bitter lesson, revisited" },
      { type: "item", id: "t1", label: "Thread: why every agent needs an undo button" },
    ],
    actions: [{ key: "noted", label: "Noted" }],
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
          "Moved “Ten predictions for the browser in 2027” to the Stacks (untouched for 31 days)",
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
    },
    {
      type: "highlight",
      id: "h9",
      label:
        "To get there, some people like to call this a software factory, but I like to keep it simple: it is all about trust. Not blind trust, but investing in your agent's environment so you can trust that your agents are going to do the right thing. It took quite a lot of effort to get there, and it took six months to get to a point where I could ship thousands of pull requests.",
    },
  ],
  actions: [{ key: "noted", label: "Noted" }],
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
      "Event sourcing is the usual name for keeping every change as a record you can replay.",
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
    body: "Done: “Ten predictions for the browser in 2027” is in the Stacks. You can undo it from Activity.",
    steps: ["Archived “Ten predictions for the browser in 2027”"],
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
export function chatSent(body: string): ChatSent {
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
    error: "The feed answered 404 three times in a row.",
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
  // en4's page cannot be read: the opening stays, with the reason.
  if (id === "en4") {
    return origin === "feed"
      ? { ...base, blocks: opening, words: 14 }
      : {
          ...base,
          blocks: opening,
          words: 14,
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

const activity = (
  over: Partial<Activity> & Pick<Activity, "id" | "action" | "summary" | "reason">,
): Activity => ({
  role: "librarian",
  origin: null,
  targetType: "item",
  targetId: "s1",
  undoneAt: null,
  createdAt: NOW - 3 * HOUR,
  ...over,
});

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
 * and an assistant, a source in Periodicals, and one change that was undone.
 */
export const ACTIVITY: Activity[] = [
  activity({
    id: "ac20",
    action: "archive_item",
    summary: "Archived “Ten predictions for the browser in 2027”",
    reason: "“Archive the browser predictions piece”",
    origin: { via: "chat", messageId: "m3" },
    createdAt: NOW - HOUR,
  }),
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
    summary: "Moved “A field guide to sync engines” to the Stacks",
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

export const MEMBERSHIP: Membership = {
  settings: {
    interests: ["AI agents", "local-first software", "calm technology"],
    exclusions: ["crypto"],
    boldness: "balanced",
    bulletinFrequency: "daily",
    pushNotifications: false,
    recall: true,
    connectors: {},
    publicist: { formats: ["x", "linkedin", "article"], pitchesPerWeek: 3, notes: "" },
  },
  rest: null,
  notes: "Prefer primary sources. Don't suggest anything about crypto.",
  connectorSections: [],
  updatedAt: NOW - 3 * DAY,
};

export const MEMBERSHIP_CARD: MembershipCard = {
  name: "David",
  memberSince: Date.UTC(2026, 11, 7, 9, 30),
  memberNumber: 1,
  items: 412,
  highlights: 1287,
  pages: 96,
};

/** A profile as a year of reading leaves it: 63 lines, the strongest first, wanted or not. */
const LEARNED: [Interest["kind"], string][] = [
  ["topic", "AI agents"],
  ["topic", "Local-first software"],
  ["author", "Martin Kleppmann"],
  ["topic", "Crypto"],
  ["site", "simonwillison.net"],
  ["topic", "Calm technology"],
  ["topic", "Sync engines"],
  ["topic", "Evaluation of language models"],
  ["author", "Maggie Appleton"],
  ["topic", "Tools for thought"],
  ["site", "interconnected.org"],
  ["topic", "Typography on screens"],
  ["topic", "CRDTs"],
  ["topic", "Urban trees"],
  ["author", "Bret Victor"],
  ["topic", "Reading habits"],
  ["site", "ink-and-switch.com"],
  ["topic", "Personal knowledge bases"],
  ["topic", "Feed readers"],
  ["topic", "Web standards"],
  ["author", "Robin Sloan"],
  ["topic", "SQLite"],
  ["topic", "Durable execution"],
  ["site", "lobste.rs"],
  ["topic", "Protocols over platforms"],
  ["topic", "Writing in public"],
  ["topic", "Risograph printing"],
  ["author", "Craig Mod"],
  ["topic", "Offline-first apps"],
  ["topic", "Design systems"],
  ["site", "pluralistic.net"],
  ["topic", "Spaced repetition"],
  ["topic", "Edge computing"],
  ["topic", "Prompt injection"],
  ["author", "Julia Evans"],
  ["topic", "Passkeys"],
  ["topic", "Accessibility"],
  ["site", "daringfireball.net"],
  ["topic", "Model Context Protocol"],
  ["topic", "Note-taking"],
  ["topic", "Browser extensions"],
  ["author", "Andy Matuschak"],
  ["topic", "Search quality"],
  ["topic", "Newsletters"],
  ["site", "news.ycombinator.com"],
  ["topic", "E-ink devices"],
  ["topic", "Service workers"],
  ["topic", "Citation practice"],
  ["author", "Tom MacWright"],
  ["topic", "Open source maintenance"],
  ["topic", "Vector search"],
  ["site", "kottke.org"],
  ["topic", "Annotation"],
  ["topic", "Urban planning"],
  ["topic", "Privacy law"],
  ["author", "Simon Willison"],
  ["topic", "Podcasts"],
  ["topic", "Indie web"],
  ["site", "theverge.com"],
  ["topic", "Wikis"],
  ["topic", "Home renovation"],
  ["topic", "Forestry"],
  ["topic", "Print design"],
];

export const INTERESTS: Interest[] = LEARNED.map(([kind, key], n) => {
  // Two corrections by the owner among what was learned: one wanted more, one wanted less.
  const correction = key === "Martin Kleppmann" ? 1 : key === "Crypto" ? -1 : null;
  const learned = key === "Crypto" ? 0.3 : Math.round(0.95 * 0.955 ** n * 100) / 100;
  return {
    id: `i${n + 1}`,
    kind,
    key,
    learned,
    evidence: key === "Crypto" ? 2 : Math.max(2, 28 - Math.floor(n / 2.4)),
    adjustment: 0,
    correction,
    weight: correction ?? learned,
    updatedAt: NOW - (n + 1) * HOUR,
  };
}).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.key.localeCompare(b.key));

export const OWNER_MEMORIES: OwnerMemory[] = [
  {
    id: "mem1",
    kind: "fact",
    body: "The owner is writing a book on urban trees.",
    onDate: null,
    state: "current",
    supersededBy: null,
    source: "chat",
    sourceId: "msg1",
    quote: "I'm writing a book on urban trees",
    createdAt: NOW - 3 * DAY,
    updatedAt: NOW - 3 * DAY,
  },
  {
    id: "mem2",
    kind: "event",
    body: "Talk at the urban forestry meetup in Ghent.",
    onDate: "2027-01-20",
    state: "current",
    supersededBy: null,
    source: "owner",
    sourceId: null,
    quote: null,
    createdAt: NOW - 2 * DAY,
    updatedAt: NOW - 2 * DAY,
  },
  {
    id: "mem3",
    kind: "task",
    body: "Send the tree chapter to the editor.",
    onDate: "2026-12-18",
    state: "current",
    supersededBy: null,
    source: "chat",
    sourceId: "msg1",
    quote: "send the tree chapter to my editor",
    createdAt: NOW - DAY,
    updatedAt: NOW - DAY,
  },
  {
    id: "mem4",
    kind: "task",
    body: "Renew the library card.",
    onDate: null,
    state: "done",
    supersededBy: null,
    source: "chat",
    sourceId: "msg0",
    quote: "remind me to renew the library card",
    createdAt: NOW - 9 * DAY,
    updatedAt: NOW - 3 * DAY,
  },
];

const RUN_AT = Date.parse("2026-12-08T09:00:00Z");
export const LIBRARIAN_RUNS: LibrarianRunList = {
  runs: [
    {
      id: "run1",
      kind: "compile",
      status: "done",
      model: "anthropic/claude-sonnet-5.5",
      startedAt: RUN_AT - 90_000,
      finishedAt: RUN_AT,
      items: 6,
      revisions: 4,
      pages: 4,
      sentences: 38,
      support: 0.91,
      unsupported: 2,
      churn: 0.18,
      contradictions: 1,
    },
    {
      id: "run2",
      kind: "chat",
      status: "done",
      model: "anthropic/claude-sonnet-5.5",
      startedAt: RUN_AT - 3_600_000,
      finishedAt: RUN_AT - 3_590_000,
      items: 0,
      revisions: 0,
      pages: 0,
      sentences: 0,
      support: null,
      unsupported: 0,
      churn: null,
      contradictions: 0,
    },
    {
      id: "run3",
      kind: "upkeep",
      status: "done",
      model: "anthropic/claude-sonnet-5.5",
      startedAt: RUN_AT - 5 * 3_600_000,
      finishedAt: RUN_AT - 5 * 3_600_000 + 120_000,
      items: 0,
      revisions: 2,
      pages: 2,
      sentences: 14,
      support: 1,
      unsupported: 0,
      churn: 0.06,
      contradictions: 0,
    },
    {
      id: "run4",
      kind: "insights",
      status: "failed",
      model: "anthropic/claude-sonnet-5.5",
      startedAt: RUN_AT - 26 * 3_600_000,
      finishedAt: RUN_AT - 26 * 3_600_000 + 40_000,
      items: 0,
      revisions: 0,
      pages: 0,
      sentences: 0,
      support: null,
      unsupported: 0,
      churn: null,
      contradictions: 0,
    },
  ],
  last30Days: {
    runs: 48,
    items: 212,
    support: 0.93,
    unsupported: 11,
  },
};

/** A passage of "The bitter lesson, revisited" as a pitch or a draft cites it. */
const cited = (id: string, quote: string) => ({
  type: "highlight" as const,
  id,
  itemId: "a1",
  title: "The bitter lesson, revisited",
  url: "https://incompleteideas.net/bitter-lesson-revisited",
  quote,
  note: null,
});

export const PITCHES: Pitch[] = [
  {
    id: "pi1",
    // A sentence or two, as the Publicist writes it: the review found it set as a heading (#389).
    angle:
      "Most agent scaffolding is temporary: the next model absorbs it. The undo log is the part that lasts, because it is what lets a person trust the rest.",
    whyNow: "You highlighted both sides of this in the last week.",
    format: "linkedin",
    topic: "AI agents",
    claims: [
      {
        text: "Sutton's revisit calls scaffolding temporary.",
        sources: [cited("h2", QUOTE_2)],
      },
    ],
    // Two passages of one item, and a note on another: each item is named once.
    support: [
      cited("h1", QUOTE_1),
      cited("h2", QUOTE_2),
      {
        type: "note",
        id: "n7",
        itemId: "t1",
        title: "Thread: why every agent needs an undo button",
        url: "https://x.com/simonw/status/1",
        quote: null,
        note: "The log is the product: without it nobody lets the agent act.",
      },
    ],
    state: "ready",
    verdicts: [{ claim: 1, supported: true, reason: "The highlight says so." }],
    checkedAt: NOW - 3 * HOUR,
    withheldReason: null,
    draftId: null,
    createdAt: NOW - 4 * HOUR,
  },
];

export const DRAFTS: Draft[] = [
  {
    id: "dr1",
    pitchId: null,
    format: "article",
    topic: "Calm technology",
    title: "Software that leaves you alone",
    // Three marks, as they are stored: the editor shows them as [source 1] to [source 3] (#389).
    body: "# Software that leaves you alone\n\nCalm technology asks for attention only when it must. [item:a3]\n\nMost reading apps do the opposite. What they add to bring a reader back is the scaffolding a better product would not need. [highlight:h2]\n\nI turned every badge off in March and read more, not less. [note:n9]",
    citations: [
      {
        type: "item",
        id: "a3",
        itemId: "a3",
        title: "Designing calm technology",
        url: "https://calmtech.com",
        quote: null,
        note: null,
        owner: false,
        publishable: true,
      },
      { ...cited("h2", QUOTE_2), owner: false, publishable: true },
      {
        type: "note",
        id: "n9",
        itemId: "a3",
        title: "Designing calm technology",
        url: "https://calmtech.com",
        quote: null,
        note: "Badges off since March. Reading went up.",
        owner: true,
        publishable: true,
      },
    ],
    publishedAt: null,
    publishedUrl: null,
    createdAt: NOW - 3 * DAY,
    updatedAt: NOW - DAY,
  },
];

export const SEARCH: SearchResult[] = [
  {
    kind: "page",
    id: "pg1",
    itemId: null,
    title: "Agent scaffolding",
    snippet: "The tools, prompts and checks built around a model so that it can act.",
    pageKind: "concept",
    matchedBy: ["keyword", "meaning"],
    score: 0.92,
  },
  {
    kind: "highlight",
    id: "h2",
    itemId: "a1",
    title: "The bitter lesson, revisited",
    snippet: QUOTE_2,
    matchedBy: ["meaning"],
    score: 0.81,
  },
  {
    kind: "item",
    id: "t1",
    itemId: "t1",
    title: "Thread: why every agent needs an undo button",
    snippet: "Every action an agent takes should be logged with enough to undo it.",
    matchedBy: ["keyword"],
    score: 0.77,
  },
  {
    kind: "note",
    id: "n1",
    itemId: "a1",
    title: "The bitter lesson, revisited",
    snippet: "This is the argument for keeping the Librarian's tools small and replaceable.",
    matchedBy: ["keyword"],
    score: 0.7,
  },
];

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

/** The member's own address and invitations, in Membership. */
export const ACCOUNT_EMAIL: AccountEmail = {
  email: "david@example.com",
  verified: true,
  pending: null,
};
/**
 * The ways to sign in, in Membership: one passkey in a passkey manager and one on a security
 * key. This is the admin's account, which signs in with a passkey only.
 */
export const SIGN_IN_WAYS: SignInWays = {
  passkeys: [
    { id: "pk1", createdAt: NOW - 12 * DAY, lastUsedAt: NOW - 2 * 3_600_000, synced: true },
    { id: "pk2", createdAt: NOW - 3 * DAY, lastUsedAt: null, synced: false },
  ],
  google: null,
  googleOffered: false,
  check: "passkey",
};
/** Two Chrome extensions connected to the account, the newest first (#240). */
export const EXTENSION_CONNECTIONS: ExtensionConnection[] = [
  { id: "a1b2c3d4e5f60718", connectedAt: NOW - 2 * DAY, expiresAt: NOW + 178 * DAY },
  { id: "0f1e2d3c4b5a6978", connectedAt: NOW - 40 * DAY, expiresAt: NOW + 140 * DAY },
];
/** The Google account that signs in to a member's account, as Membership lists it. */
export const GOOGLE_WAY: NonNullable<SignInWays["google"]> = {
  label: "david.reads@example.com",
  createdAt: NOW - 9 * DAY,
  lastUsedAt: NOW - DAY,
};
export const MY_INVITES: MyInvites = {
  left: 1,
  invites: [
    {
      id: "mi1",
      email: "sam@example.com",
      createdAt: NOW - 2 * DAY,
      expiresAt: NOW + 12 * DAY,
      state: "open",
    },
    {
      id: "mi2",
      email: "mira@example.com",
      createdAt: NOW - 20 * DAY,
      expiresAt: NOW - 6 * DAY,
      state: "used",
    },
    {
      id: "mi3",
      email: "jo@example.com",
      createdAt: NOW - 40 * DAY,
      expiresAt: NOW - 26 * DAY,
      state: "expired",
    },
  ],
};

export const INVITES: Invite[] = [
  {
    id: "iv1",
    note: "For Sam",
    email: null,
    sent: false,
    invitedBy: "David",
    createdAt: NOW - DAY,
    expiresAt: NOW + 6 * DAY,
    usedAt: null,
    usedBy: null,
    revoked: false,
  },
  {
    id: "iv2",
    note: "First invite",
    email: null,
    sent: false,
    invitedBy: null,
    createdAt: NOW - 30 * DAY,
    expiresAt: NOW - 29 * DAY,
    usedAt: NOW - 30 * DAY,
    usedBy: "David",
    revoked: false,
  },
];

const price = { input: 1, output: 5 };
export const AI_SETTINGS: AiSettings = {
  workloads: [
    {
      workload: "summarise",
      kind: "chat",
      current: { kind: "chat", model: "anthropic/claude-haiku-5.5", price },
      default: { kind: "chat", model: "@cf/mistralai/mistral-small-3.1-24b-instruct", price },
      changed: { at: NOW - 2 * DAY, by: "David" },
    },
    {
      workload: "agent",
      kind: "chat",
      current: { kind: "chat", model: "anthropic/claude-sonnet-5.5", price },
      default: { kind: "chat", model: "anthropic/claude-sonnet-5.5", price },
      changed: null,
    },
    {
      workload: "embed",
      kind: "embedding",
      current: {
        kind: "embedding",
        model: "@cf/baai/bge-m3",
        protocol: "workers-ai",
        dimensions: 1024,
        minSimilarity: 0.5,
        price,
      },
      default: {
        kind: "embedding",
        model: "@cf/baai/bge-m3",
        protocol: "workers-ai",
        dimensions: 1024,
        minSimilarity: 0.5,
        price,
      },
      changed: null,
    },
  ],
  catalogue: [
    {
      model: "anthropic/claude-haiku-5.5",
      label: "Claude Haiku 5.5",
      provider: "Anthropic",
      kind: "chat",
      price: { input: 0.1, output: 0.5 },
      scores: { summarise: 0.89, agent: 0.9 },
    },
    {
      model: "anthropic/claude-sonnet-5.5",
      label: "Claude Sonnet 5.5",
      provider: "Anthropic",
      kind: "chat",
      price: { input: 2, output: 10 },
      scores: { summarise: 0.96, agent: 0.95 },
    },
    {
      model: "@cf/mistralai/mistral-small-3.1-24b-instruct",
      label: "Mistral Small 3.1 24B",
      provider: "Workers AI",
      kind: "chat",
      price: { input: 0.351, output: 0.555 },
      scores: { summarise: 0.87 },
    },
    {
      model: "@cf/baai/bge-m3",
      label: "BGE M3",
      provider: "Workers AI",
      kind: "embedding",
      price,
      protocol: "workers-ai",
      dimensions: 1024,
      minSimilarity: 0.5,
    },
  ],
  embedDimensions: 1024,
  reembed: null,
};

export type CollectionT = Collection;
export type DraftT = Draft;

/** Background jobs on the admin page (decision 370): one run asked for, one that failed. */
const cronRun = (job: JobState["job"], minutes: number, result: Record<string, number>) => ({
  id: `run-${job}`,
  job,
  trigger: "cron" as const,
  by: null,
  status: "ok" as const,
  result,
  error: null,
  queuedAt: NOW - minutes * 60_000,
  startedAt: NOW - minutes * 60_000,
  finishedAt: NOW - minutes * 60_000 + 2_000,
});

export const JOBS: JobState[] = [
  {
    job: "stalled",
    last: cronRun("stalled", 4, { requeued: 1, failed: 0, reembeds: 0 }),
    active: null,
  },
  {
    job: "periodicals",
    last: {
      ...cronRun("periodicals", 34, { queued: 12, expired: 3 }),
      trigger: "admin",
      by: "David",
    },
    active: null,
  },
  {
    job: "librarian",
    last: {
      ...cronRun("librarian", 4, {}),
      status: "failed",
      result: null,
      error: "the Librarian did not answer",
    },
    active: null,
  },
  { job: "publicist", last: cronRun("publicist", 4, { pitchRuns: 0, rechecks: 0 }), active: null },
  {
    job: "encyclopedia",
    last: cronRun("encyclopedia", 4, { sources: 2, compiles: 1, upkeeps: 0 }),
    active: {
      ...cronRun("encyclopedia", 0, {}),
      id: "run-now",
      trigger: "admin",
      by: "David",
      status: "running",
      result: null,
      finishedAt: null,
    },
  },
  { job: "bulletin", last: null, active: null },
  { job: "summaries", last: null, active: null },
];

/** Devices that receive Bulletin notifications (decision 528). */
export const PUSH_DEVICES: PushDevice[] = [
  {
    id: "push-1",
    name: "Safari on iPhone",
    timeZone: "Europe/Brussels",
    endpoint: "https://web.push.apple.com/demo-iphone",
    createdAt: Date.UTC(2026, 11, 11, 9),
    lastPushAt: Date.UTC(2026, 11, 11, 10),
  },
  {
    id: "push-2",
    name: "Chrome on Mac",
    timeZone: "Europe/Brussels",
    endpoint: "https://fcm.googleapis.com/fcm/send/demo-mac",
    createdAt: Date.UTC(2026, 11, 10, 18),
    lastPushAt: null,
  },
];
