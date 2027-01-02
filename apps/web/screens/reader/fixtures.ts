/** The demo library's part for an open item: its text, its player, its highlights and its notes. */
import type {
  Block,
  BlockTranscript,
  Highlight,
  ItemEnrichment,
  ItemMedia,
  ItemReport,
  ItemReportAnswer,
  Link,
  Note,
} from "@library/schema";
import { DAY, HOUR, item, NOW, p } from "../make.ts";

/** A page its member shared with the admin two days ago (Report a problem), opened since. */
export const SHARED_ITEM = "a2";

/** What the admin answered to a page that was shared before (#758). */
export const ANSWERED_ITEM = "a3";
export const REPORT_ANSWER: ItemReportAnswer = {
  answer: "fixed",
  words: "The footnotes were on a second page, which the app now reads too.",
  answeredAt: NOW - DAY,
};

export const REPORT: ItemReport = {
  id: "rp1",
  note: "The footnotes are missing.",
  createdAt: NOW - 2 * DAY,
  until: NOW + 28 * DAY,
  openedAt: NOW - DAY,
};

/** An article with everything a body can play (docs/mixed-media.md); in no list, only by address. */
export const MIXED_ITEM = item({
  id: "mm1",
  title: "How a riso print is made",
  author: "Ines Prado",
  site: "print.example.org",
  url: "https://print.example.org/riso",
  mediaPlaces: [{ src: "https://media.example.org/shop-talk.mp3", at: 2472 }],
  createdAt: NOW - 3 * HOUR,
});

/** An episode whose file does not load: its address answers nothing here. */
export const SILENT_ITEM = item({
  id: "mm3",
  type: "audio",
  title: "The last shop that prints on a riso",
  author: "Shop Talk",
  site: "pod.example.org",
  url: "https://pod.example.org/riso-shop",
  createdAt: NOW - 5 * HOUR,
});

/** An episode, left where its transcript is being read; in no list, only by address. */
export const AUDIO_ITEM = item({
  id: "au1",
  type: "audio",
  title: "The quiet half of a print shop",
  author: "Shop Talk",
  site: "media.example.org",
  url: "https://media.example.org/quiet-half.mp3",
  progress: "in_progress",
  readingFraction: 0.3,
  mediaPosition: 20,
  createdAt: NOW - 5 * HOUR,
});

/** An article with drawings, diagram source, an embedded post and a gist (step 4 of that page). */
export const DRAWN_ITEM = item({
  id: "mm2",
  title: "How a page reaches the press",
  author: "Ines Prado",
  site: "print.example.org",
  url: "https://print.example.org/pipeline",
  createdAt: NOW - 4 * HOUR,
});

/** Nothing of it plays, and no transcript can be made of it. */
export const SILENT_MEDIA: ItemMedia = {
  itemId: SILENT_ITEM.id,
  player: { kind: "audio", src: "https://media.example.org/gone.mp3" },
  transcript: {
    status: "failed",
    source: null,
    partial: false,
    error: "its site does not give the file to the app",
    possible: true,
  },
  visual: { status: "none", scenes: [], partial: false, error: null },
  body: [],
};

/** An article whose summary could not be made (#1034); in no list, only by address. */
export const UNSUMMARISED_ITEM = item({
  id: "ns1",
  title: "Notes from a small print shop",
  author: "Ines Prado",
  site: "print.example.org",
  url: "https://print.example.org/notes",
  enrichment: "failed",
  createdAt: NOW - 5 * HOUR,
});

const said = (start: number, text: string): Block => ({
  type: "paragraph",
  content: [{ text }],
  time: { start, end: start + 20 },
});

/** A poster drawn here, so a test asks no site for a picture. */
export const poster = (words: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#2f5ae0"/><circle cx="930" cy="330" r="210" fill="#ff7fb6"/><text x="70" y="640" font-family="sans-serif" font-size="76" font-weight="800" fill="#fff">${words}</text></svg>`,
  )}`;

/** A small picture with a file of its own, where a drawing would not be offered for capture. */
const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAeAAAAEOAgMAAAAs9Cz0AAAACVBMVEUvWuD/f7b///++jAYtAAADpUlEQVR42u2cMY7bMBBFRa7Us3ByhJyDRQ6gIgFyxmwKH0HHSJk+W6i3EKUIsNj1ktL/1JCBFv83hkXaz39mSI5cqOskSZIkSZIkSZIkSZIkSZKkrFyVbx3Grlt/NAe7L/9eb9eNSQ/1uN3Dp58twc/cbbI9+OvLb//4KzfNW3M/bLyrCXbx9fuxFfhyv7Aage8N5y37uobzliFwKDectQyBP5cbzlpGwEPKSFIRvgiBAxrrAQ4DBHYxvyiQWnCl4D4bLqC0suUFgMdsuBK/EL6+D3bwsR2YM9+DS2Qsj3T6wx5cIn15pNMjHlwiwFIOVH/l0a8LZbtHdsijiRugIsSD4eHExeIUJ8c8nLhQnOJkNDy8RIbyFKcGPR6/eODOILDgcfeUQVKcGvW4DVec4tRnPdFRjMUpTgx7YjqwbeLyREextW06drF5ZnYora3EuGfOuaG8A3YMuGcryCrHI9gwQj8p4mBHlNB+axRwcF9izCLUI9ycI0u8h8GOCel+f+Jg8AVvzm1DHZmYArmPIHhgm2crx4G5jtxoBAycdTZUdtxTuUcOzB4Dj2S1Wzl23MmL/GPgIPCFOjsMHUeun4TWWATArryDPub4AjfbxE8JADge6N2POB5K/3M4CmZvDLEQ9LvgXUdDJcc9uTLMwPs7xIXfuO5r3xetU1fFMXIKjDXAka5QGzBUsq8LH6y1uA3GKiXYO44Fu4EFGNwcDm+bvjSGgV9cYQsMOxmMHeO5i7ZgfGe4mIKJvdCZghkboyWYSVxvCKZK9XkB9CW/1B/YCIOZY3I7GszAbNaOLOVXrNtj9x3+5J9vlf4DqSyBBRZYYIGbgpeSeQq1wAKntILzZoX6vOCpYJpCfS7wXLDcFeqKLciiULc6nub3FOqJn3RyxzNfCCd3vPBzTu545evg7FvmRE85u+OZLgMj8ELPOHuoVzoZVo4ndsLpW5+ZzYUVeGHHrcArG5Hzt7cTOWwGnslMmIEXctQMvJLxsCuuiRu0A89cOOzACzdmB165aBhuIBM1ZAieqWAYghdqxBC8ZmN9rfxXxMyUnSV4Ya5bgnOxvtYGZ2K9dtXBt+TVp/rg9B4yNQA/wWEwBqfK69oCnLB865qA31q+tgG/sXzrGoHvLV9bgbvfG+/q3km8fFbUbWoIfvGUqq2nRlW4d3ombz6tqu8qkB+B53PVAHfd7bHd3eJ/u00VWGCBBRZYYIEFliRJkiRJkiRJkiRJkiRJelf6C+gchlUJLJuFAAAAAElFTkSuQmCC";

/** What the reader says above a book that was not read whole (decision 1884). */
export const BOOK_MISSING = "One chapter of this book could not be read and was left out.";

/** The start of a saved book, with a picture from it. */
export const BOOK: Block[] = [
  { type: "heading", level: 2, content: [{ text: "Light on two sides" }] },
  p(
    "A room with windows in one wall only is a room people leave. The far side stays dim, faces are hard to read against the glare, and nobody can say why they would rather sit in the kitchen.",
  ),
  {
    type: "image",
    src: PICTURE,
    alt: "A small house under a large sun",
    caption: [{ text: "A house one room deep gets the sun from both sides." }],
  },
  p("Three rooms, measured through one winter day, with the lamps off:"),
  // Wider than a phone's column, and than the text's own where the details stand beside it.
  {
    type: "table",
    rows: [
      ["Room", "Windows", "Nine o'clock", "Noon", "Three o'clock", "Lamps on at"],
      ["Kitchen", "East and south", "420 lux", "610 lux", "380 lux", "A quarter past four"],
      ["Study", "North", "90 lux", "160 lux", "80 lux", "All day"],
      ["Bedroom", "West", "110 lux", "210 lux", "340 lux", "Half past four"],
    ].map((row, at) => ({
      cells: row.map((text) => ({ header: at === 0, content: [{ text }] })),
    })),
  },
  {
    type: "paragraph",
    content: [
      {
        text: "Give each room daylight from two sides and the shadows soften. It costs a more wrinkled outline and a few more corners, and it is worth both.",
      },
      { text: "1", marks: ["sup"], id: "ref-1", to: "note-1" },
    ],
  },
  { type: "heading", level: 2, content: [{ text: "Notes" }] },
  {
    type: "list",
    ordered: true,
    items: [
      [
        {
          type: "paragraph",
          content: [
            {
              text: "The idea is older than its name: see the long houses of the coast. ",
              id: "note-1",
            },
            { text: "↩", to: "ref-1" },
          ],
        },
      ],
    ],
  },
];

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

/** An episode's transcript. */
export const EPISODE: Block[] = [
  p("What a print shop does when the presses are off."),
  { type: "heading", level: 2, content: [{ text: "Transcript" }] },
  said(0, "People picture the drum turning. Most of the day it does not."),
  said(20, "Most of the day is paper: counting it, drying it, and keeping it flat."),
  said(40, "The ink is the loud half. Paper is the quiet half, and it decides the print."),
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
  { type: "heading", level: 1, content: [{ text: "What the lesson does not say" }] },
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

export const QUOTE_1 =
  "general methods that use computation are ultimately the most effective, and by a large margin";

export const QUOTE_2 =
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
