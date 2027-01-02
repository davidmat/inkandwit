/**
 * The portal's names for workloads and background jobs, in the product's words.
 */
import type {
  AiEffort,
  AiWorkload,
  FailureKind,
  Integration,
  IntegrationFailure,
  JobName,
  OutsideReason,
  OutsideStore,
  StatStage,
} from "@library/schema";

/** How hard a model thinks, in words (decision 1801). */
export const EFFORT_WORDS: Record<AiEffort, string> = {
  low: "A little",
  medium: "Some",
  high: "Hard",
  xhigh: "Harder",
  max: "As hard as it can",
};

/** What each workload is called on the page and what it does, in the product's words. */
export const FEATURES: Record<AiWorkload, { name: string; does: string }> = {
  summarise: {
    name: "Summaries and Topics",
    does: "Writes the summary, key points and “why this matters to you” of every save, and suggests its tags and Topics.",
  },
  decide: {
    name: "Quick decisions",
    does: "Answers the small questions about every save: its type, its triage score for Up next, which tags and Topics fit; and whether two highlights are related. Answers it is unsure of go on to the model of Summaries or of Links.",
  },
  relate: {
    name: "Links",
    does: "Settles whether a highlight is linked to another one, to an item or to an Encyclopedia page when the quick answer is unsure, and explains the link with quotes as evidence.",
  },
  embed: {
    name: "Search by meaning",
    does: "Turns items, highlights, notes and Encyclopedia pages into vectors, for search by meaning and for finding related highlights.",
  },
  agent: {
    name: "Librarian and Publicist",
    does: "Runs the daily review, reads the feeds, proposes Acquisitions, answers in the Bulletin, and writes pitches and drafts.",
  },
  repair: {
    name: "Extraction repair",
    does: "Turns a page's raw HTML into clean text when both extractors fail.",
  },
  transcribe: {
    name: "Transcripts",
    does: "Turns the speech in audio and video files into timed transcripts.",
  },
  watch: {
    name: "Watching videos",
    does: "Watches YouTube videos: a transcript when there are no captions, and the visual pass of slides, code and diagrams.",
  },
  websearch: {
    name: "Web search",
    does: "Searches the web for the Librarian, from ideas in a member’s items, highlights and pages, never from the name of a Topic alone. It suggests what it finds as Acquisitions, and answers from it in Chat.",
  },
  describe: {
    name: "Describing pictures",
    does: "Describes the images, PDF regions and video frames you capture, and the first figures of an article, so they can be found by search. Needs a model that reads images.",
  },
  recipe: {
    name: "Feeds from pages",
    does: "Writes the recipe that reads a page's list of articles, once, when somebody asks for a feed of a page that has none, and again when you ask for a repair. The checks afterwards use no model.",
  },
};

/** "Run now" also asks each library that is in a store of its own (decision 1151). */
const STORES_ASKED: [string, string] = [
  "library in its own store asked",
  "libraries in their own stores asked",
];

/** One press asks 500 of them, the members seen last first: the rest keep to their own alarms. */
const STORES_LEFT: [string, string] = [
  "library in its own store left to its own schedule",
  "libraries in their own stores left to their own schedule",
];

/** What each job is called on the page, what it does, and how its counts read. */
export const JOBS: Record<
  JobName,
  { name: string; does: string; counts: Record<string, [one: string, many: string]> }
> = {
  stalled: {
    name: "Stalled saves",
    does: "Queues again the steps of a save (snapshot, transcript, summary…) that have stopped moving for 20 minutes, gives up on one that has failed six times, and starts again a re-embedding of the library that has stopped moving. A summary or a transcript that waits because its account is past twice its allowance is left waiting, and queued once it may be made. Once page rendering is on again, tries the pages saved while it was off, a few a run.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      requeued: ["step queued again", "steps queued again"],
      failed: ["step given up", "steps given up"],
      reembeds: ["re-embedding started again", "re-embeddings started again"],
      retried: ["failed page tried again", "failed pages tried again"],
      reread: ["page read again in a browser", "pages read again in a browser"],
    },
  },
  periodicals: {
    name: "Feed checks",
    does: "Checks the sources that are due and lets unsaved entries expire after 30 days. Run now checks every source not checked in the last 5 minutes.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      queued: ["source checked", "sources checked"],
      expired: ["entry expired", "entries expired"],
    },
  },
  librarian: {
    name: "The Librarian",
    does: "The daily review, the weekly look on the web for Acquisitions, and an hourly read of new feed entries. Run now runs them for every account; each still happens once a day, week or hour.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      reviews: ["review", "reviews"],
      readings: ["reading", "readings"],
    },
  },
  publicist: {
    name: "The Publicist",
    does: "Looks for pitches once a day, and checks again pitches whose grounding check did not finish. Run now looks for every account; still once a day.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      pitchRuns: ["pitch run", "pitch runs"],
      rechecks: ["check redone", "checks redone"],
    },
  },
  encyclopedia: {
    name: "The Encyclopedia",
    does: "Writes source pages, compiles new material once it has settled for 10 minutes, and tends the pages once a day. Run now compiles without waiting.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      sources: ["source page", "source pages"],
      compiles: ["compile", "compiles"],
      upkeeps: ["upkeep", "upkeeps"],
    },
  },
  bulletin: {
    name: "Bulletin and Chat",
    does: "Fades Bulletin cards left untouched for 7 days, puts the day's housekeeping on its changes card, and removes Chat messages older than 7 days.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      faded: ["card faded", "cards faded"],
      reported: ["changes card", "changes cards"],
      pruned: ["message removed", "messages removed"],
    },
  },
  summaries: {
    name: "Summaries",
    does: "Rewrites the summaries an older prompt wrote, a dozen items at a time, as a short English gist, key points and what reading it gives, and takes away those of items with too little text. Tags, Topics and triage stay as they are. Also indexes the passages of long texts that have none yet, so search finds them by meaning. Stops for an account at its allowance.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      rewritten: ["summary rewritten", "summaries rewritten"],
      left: ["still to rewrite", "still to rewrite"],
      failed: ["rewrite failed", "rewrites failed"],
      passages: ["text indexed by passage", "texts indexed by passage"],
      passagesFailed: ["text not indexed", "texts not indexed"],
      refused: ["account at its allowance", "accounts at their allowance"],
    },
  },
  push: {
    name: "Push notifications",
    does: "Sends each member with pushes on at most one a day, for a Bulletin card newer than the last one, never between 22:00 and 08:00 on the device's clock. Removes devices the push service no longer knows.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      sent: ["push sent", "pushes sent"],
      gone: ["device removed", "devices removed"],
    },
  },
  "x-compliance": {
    name: "X compliance",
    does: "Every six hours, asks X which of the posts read through the X API were deleted, made private, or its account deactivated or suspended, and removes those copies, as X's terms ask. What is left of a thread that lost a post is read again into the same items. A post X reports as edited is read again, once, and the items made from it are captured again. Off when no X API token is set.",
    counts: {
      started: ["check started", "checks started"],
      posts: ["post sent to X", "posts sent to X"],
      captures: ["capture removed", "captures removed"],
      items: ["item emptied", "items emptied"],
      trimmed: ["item kept without the post", "items kept without the post"],
      restored: ["item captured from what is left", "items captured from what is left"],
      covered: ["item's posts put back under the check", "items' posts put back under the check"],
      emptied: ["restored item emptied again", "restored items emptied again"],
      failed: ["check failed at X", "checks failed at X"],
      edits: ["post reported as edited", "posts reported as edited"],
      edited: ["edited post read again", "edited posts read again"],
      recaptured: ["item captured again", "items captured again"],
    },
  },
  "made-feeds": {
    name: "Made feeds",
    does: "Looks at the feeds made from pages that have none. When a page was laid out anew and its feed has found nothing for three days, a model writes a new recipe, which is kept only when it finds a piece the feed already holds: once a week for a feed, five a day at most. Counts the feeds that have failed for a week, which the Health page then tells.",
    counts: {
      failing: ["feed failing for a week", "feeds failing for a week"],
      mended: ["feed mended", "feeds mended"],
      unmended: ["feed that could not be mended", "feeds that could not be mended"],
    },
  },
  storage: {
    name: "Stored files",
    does: "Measures what each account keeps in files, once a day, by listing the files themselves: saved copies, uploads, recordings, captures. The portal's Fair use page shows the sum against the limit set there. An account with many files takes more than one run. Run now measures again whatever the day.",
    counts: {
      measured: ["account measured", "accounts measured"],
      unfinished: ["account still being measured", "accounts still being measured"],
      waiting: ["account waiting for the next run", "accounts waiting for the next run"],
      files: ["file counted", "files counted"],
      orphans: ["file without an item deleted", "files without an item deleted"],
    },
  },
  statistics: {
    name: "Statistics",
    does: "Counts the day so far for the Statistics page, about once an hour, and closes each day half an hour after it ends. A closed day is never counted again, so its totals stay when an account is removed. Run now counts today at once.",
    counts: {
      days: ["day counted", "days counted"],
      closed: ["day closed", "days closed"],
    },
  },
  retention: {
    name: "Retention",
    does: "Deletes what is past the time it is kept: what a member deleted 30 days ago, with its words in every log, its file and its vector; expired sessions and sign-ins; behaviour events after 180 days; activity, closed cards and earlier versions of a page after a year; the ledger after 400 days; and X posts no library holds any more. A lot to delete takes more than one run. Run now deletes nothing sooner.",
    counts: {
      stores: STORES_ASKED,
      storesLeft: STORES_LEFT,
      leftovers: [
        "leftover of signing in or syncing deleted",
        "leftovers of signing in or syncing deleted",
      ],
      history: ["old record deleted", "old records deleted"],
      erased: ["deleted thing erased", "deleted things erased"],
      purged: ["permanent deletion finished", "permanent deletions finished"],
      left: ["permanent deletion not finished yet", "permanent deletions not finished yet"],
      files: ["file deleted", "files deleted"],
      posts: ["kept X post deleted", "kept X posts deleted"],
    },
  },
  removals: {
    name: "Account removals",
    does: "Deletes what is past its day: the accounts whose 30 days to undo have passed (every row, stored file, vector and the Librarian's own state), requests for an invitation that waited 90 days, invites nobody used, 30 days after they expired or were withdrawn, links back into an account, a day after they were made, round trips to Google that were given up, and reports of a problem whose page is no longer shared (stopped by its member, or 30 days old). A large library takes more than one run. Run now deletes nothing sooner.",
    counts: {
      removed: ["account deleted", "accounts deleted"],
      unfinished: ["account still being deleted", "accounts still being deleted"],
      rows: ["row deleted", "rows deleted"],
      files: ["file deleted", "files deleted"],
      vectors: ["vector deleted", "vectors deleted"],
      requests: ["request for an invitation deleted", "requests for an invitation deleted"],
      invites: ["unused invite deleted", "unused invites deleted"],
      links: ["link back into an account deleted", "links back into an account deleted"],
      trips: ["round trip to Google forgotten", "round trips to Google forgotten"],
      reports: ["report of a problem deleted", "reports of a problem deleted"],
    },
  },
  moves: {
    name: "Libraries on their way",
    does: "Goes on with the move of a library into its member's own store when the move was asked for and not begun, or stopped on its way. A move at work is left alone. Run now moves nothing that was not asked for.",
    counts: {
      sent: ["move gone on with", "moves gone on with"],
      moving: ["library on its way", "libraries on their way"],
      freed: [
        "library that no move held given back to the database",
        "libraries that no move held given back to the database",
      ],
    },
  },
};

/** What each stage of the pipeline is called on the Statistics page, and what it does. */
export const STAGES: Record<StatStage, { name: string; does: string }> = {
  snapshot: { name: "Snapshot", does: "Fetches the page or file and keeps the original." },
  extract: { name: "Extraction", does: "Turns the original into text to read." },
  transcribe: { name: "Transcript", does: "Writes down what is said in audio and video." },
  enrich: { name: "Summary and Topics", does: "Writes the summary and suggests tags and Topics." },
  connect: { name: "Links", does: "Embeds the text and links related highlights." },
  visual: {
    name: "Visual pass",
    does: "Watches a video for slides, code and diagrams, and describes the figures of an article.",
  },
};

/** Why a stage failed, as the Statistics page says it: a kind, never the error's own words. */
export const FAILURES: Record<FailureKind, string> = {
  blocked: "The site answered with a bot check",
  address: "The address is no public web page",
  "too-large": "The page or the media was over a limit",
  file: "A stored file was missing or incomplete",
  nothing: "There was nothing to work on: no text, no captions, nothing said",
  fetch: "The page or the media could not be fetched",
  model: "A model call failed or was held",
  room: "The member's library had no room for the file",
  other: "Something else",
};

/** What the Librarian's and the Publicist's kinds of run are called. Another kind keeps its word. */
export const RUNS: Record<string, string> = {
  review: "Daily review",
  periodicals: "Feeds read",
  discover: "Discovery",
  references: "References followed",
  chat: "Chat answer",
  comment: "Comment answered",
  compile: "Pages written",
  upkeep: "Encyclopedia upkeep",
  insights: "Insights",
  pitches: "Pitches",
  grounding: "Pitch check",
  draft: "Draft",
  other: "Other",
};

/**
 * The services of the integrations gateway (decision 844): what each is, what it does for the
 * app, and what happens while it is switched off.
 */
export const INTEGRATION_WORDS: Record<
  Integration,
  { name: string; does: string; off: string; unready?: string }
> = {
  x: {
    name: "X",
    does: "Reads a saved link to a post, a thread or an Article through the X API, once for everyone. X bills every post it returns. A post that is gone is the post's doing and is not counted as a failed call.",
    off: "No post is read from X. A saved link to one is read as a web page, which usually shows little; posts that are already kept are still used. The check for deleted posts goes on, because X's terms ask for it for as long as copies are kept.",
    unready:
      "This environment has no X API token. Once X_API_BEARER_TOKEN is a GitHub secret and a deploy has run, posts are read through the API.",
  },
  websearch: {
    name: "Web search",
    does: "The Librarian's search of the web, with the provider chosen under Models.",
    off: "The Librarian does not search the web. What it would have looked for waits, and it says so.",
  },
  rendering: {
    name: "Page rendering",
    does: "Opens a saved page in a browser when a plain fetch got little of it: a page built by script, or one that answered with a bot check. A page it could not open, a dead link for one, is the page's doing and is not counted as a failed call.",
    off: "A page is kept as a plain fetch got it. One the fetch got nothing of fails: after a bot check at once, with the note to save it with the extension, and otherwise saying that page rendering is off. It is not held until this is on again, because only a failed page can be tried again from its reader or saved with the extension.",
  },
  podcasts: {
    name: "Podcast directory",
    does: "Looks up an episode linked from Apple Podcasts in Apple's public directory, which needs no key, to find its audio file, title, show and notes, so the episode is saved as audio with a player and a transcript (decision 852).",
    off: "A link to an episode on Apple Podcasts is read as a web page, which plays nothing: it is saved as a page, without its audio or a transcript. Links from other podcast apps, and episodes from feeds, are not affected.",
  },
  posts: {
    name: "Mastodon and Bluesky",
    does: "Reads a saved link to a post with the rest of its author's thread: from the Mastodon server the link names, or from Bluesky's public service (decision 1639). Neither needs a key or costs anything. A post that is gone, and one Mastodon server that does not answer, are not counted as failed calls.",
    off: "A link to a post is read as a web page: it keeps what the page says of itself, which is the post's own words without its pictures or the rest of the thread.",
  },
  transcripts: {
    name: "Transcripts",
    does: "A model listens to a recording or watches a video: the transcript of a video or an episode whose platform publishes no captions, a video's visual pass, and the description of a moment captured from a video.",
    off: "A video or an episode keeps the captions its platform publishes. One without waits for its transcript, and for its summary with it, until this is on again. A video's visual pass and the description of a moment captured from a video go without.",
  },
};

/** Why a call to a service failed, as the Integrations page says it. */
export const INTEGRATION_FAILURE_WORDS: Record<IntegrationFailure, string> = {
  limited: "the service said too much was asked of it",
  refused: "the service refused the app's key",
  down: "the service answered with an error of its own",
  unreachable: "no answer came",
  other: "it failed in another way",
};

/**
 * A reading outside the portal (decisions 763 and 849): the two reasons it may be done for, and
 * the two stores it can be of, as the audit log's form and its table say them.
 */
export const OUTSIDE_REASON_WORDS: Record<OutsideReason, string> = {
  legal: "The law required it",
  security: "A security incident",
};
export const OUTSIDE_STORE_WORDS: Record<OutsideStore, string> = {
  database: "The database",
  files: "The saved files",
};
