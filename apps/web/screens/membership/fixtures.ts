/** The demo library's part for Membership and its parts: the account, who the member is, what is theirs. */
import type {
  AccountEmail,
  ConnectedAssistant,
  DataRequest,
  ExportPlan,
  ExtensionConnection,
  Interest,
  LibrarianRunList,
  Membership,
  MembershipCard,
  MyInvites,
  OwnerMemory,
  SignInWays,
} from "@library/schema";
import { DAY, HOUR, NOW } from "../make.ts";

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
    {
      id: "pk1",
      createdAt: NOW - 12 * DAY,
      lastUsedAt: NOW - 2 * 3_600_000,
      synced: true,
      current: true,
    },
    { id: "pk2", createdAt: NOW - 3 * DAY, lastUsedAt: null, synced: false, current: false },
  ],
  google: null,
  googleOffered: false,
  check: "passkey",
};

/** The assistants connected to the account, as they named themselves (decision 1493). */
export const ASSISTANT_CONNECTIONS: ConnectedAssistant[] = [
  {
    id: "5c1d7a52-6f0e-4a39-9c57-2f1f0a9e4b10",
    name: "ChatGPT",
    connectedAt: NOW - 3 * DAY,
    lastUsedAt: null,
  },
  {
    id: "9e0b4c86-13d7-4f2b-8a61-7d2c5b3f6e21",
    name: "Claude",
    connectedAt: NOW - 24 * DAY,
    lastUsedAt: NOW - DAY,
  },
];
/** An iPhone app and a Chrome extension connected to the account, the newest first (#240). */
export const EXTENSION_CONNECTIONS: ExtensionConnection[] = [
  {
    id: "a1b2c3d4e5f60718",
    client: "app",
    connectedAt: NOW - 2 * DAY,
    expiresAt: NOW + 178 * DAY,
  },
  {
    id: "0f1e2d3c4b5a6978",
    client: "extension",
    connectedAt: NOW - 40 * DAY,
    expiresAt: NOW + 140 * DAY,
  },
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
