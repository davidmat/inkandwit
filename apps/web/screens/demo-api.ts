/**
 * An `Api` that answers from the fixtures, for drawing every screen without a server.
 * The screen's state comes from `localStorage["screens.state"]`:
 * `ready` (the default), `empty`, `loading` (page data never arrives), `error` (page data fails)
 * `signed-out` or `offline` (no network, and page data not kept on the device, as the service
 * worker answers then), `member` (signed in to an account that is not an admin's) or `leaving`
 * (signed out, and signing in finds an account its member deleted and can still keep), or
 * `nothing-to-read` (the Reading shelf is read through, and the library holds the rest). The
 * account and its Collections always load, so the shell is drawn. A test that wants a page drawn
 * again while its data is on the way sets `localStorage["screens.hold"]` once the first draw is
 * there: page data asked for after that never arrives.
 */
import {
  ACTIVITY_TARGETS,
  type BlockTranscript,
  type Card,
  type Item,
  type ItemReport,
  REPORT_DAYS,
  type Shelf,
} from "@library/schema";
import { type Api, ApiError } from "../src/api";
import { NO_ANSWER, NOT_THERE } from "../src/failures";
import { OFFLINE_MESSAGE } from "../src/offline-rules";
import { waiting } from "../src/outbox";
import * as F from "./fixtures";

type State =
  | "ready"
  | "empty"
  | "loading"
  | "error"
  | "signed-out"
  | "offline"
  | "member"
  | "leaving"
  | "google"
  | "nothing-to-read";
const state = (localStorage.getItem("screens.state") ?? "ready") as State;

const never = <T>() => new Promise<T>(() => {});
const fail = () =>
  Promise.reject(
    state === "offline" ? new ApiError(503, OFFLINE_MESSAGE) : new ApiError(500, NO_ANSWER),
  );

/** Asked on every read, unlike the state: it is set while the app is open. */
const held = () => localStorage.getItem("screens.hold") !== null;
/** A library of many Collections, for the screen that finds one by its name (decision 835). */
const crowded = () => localStorage.getItem("screens.collections") === "many";

/** Page data: the fixture, or the state's stand-in for it. */
function data<T>(ready: T, empty: T): Promise<T> {
  if (state === "loading" || held()) return never();
  if (state === "error" || state === "offline") return fail();
  return Promise.resolve(state === "empty" ? empty : ready);
}

/** The library's items: all of them, or all but the Reading shelf's once that is read through. */
const kept = () =>
  state === "nothing-to-read" ? F.ITEMS.filter((i) => i.shelf !== "reading") : F.ITEMS;

const shelfItems = (shelf?: Shelf) => kept().filter((i) => (shelf ? i.shelf === shelf : true));

const counts = () => ({
  reading: shelfItems("reading").length,
  reference: shelfItems("reference").length,
  stacks: shelfItems("stacks").length,
  done: shelfItems("done").length,
  all: kept().length,
  deleted: F.DELETED.length,
});

const found = (id: string): Item => {
  const item = F.itemById(id);
  if (!item) throw new ApiError(404, NOT_THERE);
  return item;
};

const ok = <T>(value: T) => Promise.resolve(value);

/** The pages shared with the admin (Report a problem): one from the start, and what is reported. */
const shares = new Map<string, ItemReport>([[F.SHARED_ITEM, F.REPORT]]);

/** The players whose transcript was asked for: each is being made from then on. */
const asked = new Set<string>();
const bodyTranscripts = (id: string): BlockTranscript[] =>
  id === "mm1"
    ? F.MIXED_TRANSCRIPTS.map((t) => (asked.has(t.src) ? { ...t, status: "pending" } : t))
    : [];

/** The cards the board reported as seen: the next reading of the Bulletin has them seen. */
const seenCards = new Set<string>();
const boardCards = (): Card[] =>
  [F.QUOTED_CARD, ...F.CARDS].map((c) =>
    c.state === "new" && seenCards.has(c.id) ? { ...c, state: "seen" } : c,
  );

/**
 * The outbox (decision 484) is the app's own storage with nothing behind it: a screen of what
 * waits to be sent fills it and asks for it with `localStorage["screens.outbox"]`. Nothing is
 * ever sent from here, so what waits goes on waiting.
 */
const queued = localStorage.getItem("screens.outbox") !== null;

export const demoApi: Api = {
  ...(queued
    ? {
        outbox: {
          signedIn: async () => {},
          send: async () => {},
          waitingCount: async () => (await waiting("u1")).length,
        },
      }
    : {}),
  me: () =>
    ok(
      state === "signed-out" || state === "leaving"
        ? null
        : { id: "u1", name: "David", admin: state !== "member" && state !== "google" },
    ),
  setup: () => ok(F.SETUP),
  health: () => ok({ status: "ok", commit: "demo", environment: "local" }),
  upload: () => ok({ id: "new", type: "pdf", status: "queued" }),
  save: () => ok({ id: "new", type: "article", status: "queued" }),
  media: (id) =>
    data(
      {
        itemId: id,
        player: { kind: "youtube", videoId: "durable-vid1" },
        transcript: { status: "done", source: "captions", partial: false, error: null },
        visual: {
          status: "done",
          scenes: [
            { start: 0, end: 20, text: 'Title card: "Building durable agents on Workers"' },
            { start: 20, end: 60, text: "Slide: a diagram of an agent, its log and its tools" },
            { start: 60, end: 80, text: "Code on screen: a tool call wrapped in a step" },
          ],
          partial: false,
          error: null,
        },
        body: bodyTranscripts(id),
      },
      {
        itemId: id,
        player: null,
        transcript: { status: "pending", source: null, partial: false, error: null },
        visual: { status: "none", scenes: [], partial: false, error: null },
        body: [],
      },
    ),
  requestTranscript: () => ok(undefined),
  requestBlockTranscript: (_, src) => {
    asked.add(src);
    return ok(undefined);
  },
  requestVisualPass: () => ok(undefined),
  layout: () => ok({ pages: [] }),
  file: () => fail(),
  listItems: (page = {}) =>
    page.view === "deleted"
      ? data({ items: F.DELETED, next: null }, { items: [], next: null })
      : data({ items: shelfItems(page.shelf), next: null }, { items: [], next: null }),
  shelves: () =>
    data(counts(), { reading: 0, reference: 0, stacks: 0, done: 0, all: 0, deleted: 0 }),
  upNext: () =>
    state === "nothing-to-read"
      ? ok({ entries: [] })
      : data(
          {
            entries: [
              // The reasons are the API's own (`score()` in apps/api/src/review.ts), and the order is
              // its ranking, which is not the list's: the list is newest first.
              {
                rank: 1,
                reason: "42% in, and it matches your Topic AI agents.",
                item: found("a1"),
              },
              {
                rank: 2,
                reason: "60% in, and rated highly relevant when you saved it.",
                item: found("p1"),
              },
              { rank: 3, reason: "Matches Martin Kleppmann's writing.", item: found("a2") },
              { rank: 4, reason: "Matches what you read on x.com.", item: found("t1") },
              {
                rank: 5,
                reason: "Back from the Archive: related to what you just read.",
                item: { ...found("s2"), resurfaced: true },
              },
            ],
          },
          { entries: [] },
        ),
  moveToShelf: async (id, shelf) => ({ ...found(id), shelf }),
  deleteItem: () => ok(undefined),
  restoreItem: async (id) => found(id),
  deleteItemPermanently: () => ok(undefined),
  itemReport: (id) => ok(shares.get(id) ?? null),
  reportItem: (id, note) => {
    const report: ItemReport = {
      id: `report-${id}`,
      note,
      createdAt: F.NOW,
      until: F.NOW + REPORT_DAYS * 86_400_000,
      openedAt: null,
    };
    shares.set(id, report);
    return ok(report);
  },
  stopItemReport: (id) => {
    shares.delete(id);
    return ok(undefined);
  },
  getItem: (id) =>
    state === "loading"
      ? never()
      : state === "error" || state === "offline"
        ? fail()
        : (async () => found(id))(),
  getContent: (id) =>
    ok({
      itemId: id,
      blocks: id === "v1" ? F.VIDEO : id === "mm1" ? F.MIXED : id === "mm2" ? F.DRAWN : F.ARTICLE,
      extractor: { name: "defuddle", version: "1" },
      quality: 0.9,
    }),
  saveProgress: async (id) => found(id),
  savePlace: () => ok(undefined),
  opened: async (id) => found(id),
  listHighlights: (id) =>
    ok(
      id === "a1" && state !== "empty"
        ? { highlights: F.HIGHLIGHTS, notes: F.NOTES }
        : { highlights: [], notes: [] },
    ),
  createHighlight: (itemId, body) =>
    ok({
      highlight: {
        id: "h-new",
        itemId,
        kind: "text" as const,
        capture: null,
        quote: body.quote,
        prefix: body.prefix ?? "",
        suffix: body.suffix ?? "",
        position: body.position ?? null,
        time: null,
        rects: null,
        createdAt: F.NOW,
        updatedAt: F.NOW,
      },
      note: null,
    }),
  createCapture: () => fail(),
  dataRequests: () => ok({ requests: state === "empty" ? [] : F.DATA_REQUESTS }),
  askDataRequest: () => ok(F.DATA_REQUESTS[0] as (typeof F.DATA_REQUESTS)[number]),
  exportPlan: () => ok(F.EXPORT_PLAN),
  exportUrl: (part) => `/screens-media/${part}.zip`,
  captureMediaUrl: (id) => `/screens-media/${id}.png`,
  deleteHighlight: () => ok(undefined),
  addNote: () => fail(),
  editNote: () => fail(),
  deleteNote: () => ok(undefined),
  updateItem: async (id) => found(id),
  getEnrichment: (id) =>
    ok(
      id === "a1"
        ? F.ENRICHMENT
        : { itemId: id, summary: null, keyPoints: [], whyItMatters: null, tags: [], topics: [] },
    ),
  itemLinks: (id) => ok({ links: id === "a1" ? F.LINKS : [] }),
  dismissLink: () => ok(undefined),
  listCollections: (forItem) =>
    ok({
      collections:
        state === "empty"
          ? []
          : crowded()
            ? [...F.COLLECTIONS, ...F.MORE_COLLECTIONS]
            : F.COLLECTIONS,
      suggested: forItem ? ["c1"] : [],
    }),
  createCollection: (name) => ok({ ...(F.COLLECTIONS[0] as F.CollectionT), id: "new", name }),
  getCollection: (id) =>
    data(
      {
        collection: F.COLLECTIONS.find((c) => c.id === id) ?? (F.COLLECTIONS[0] as F.CollectionT),
        // As many as the list says it holds.
        items: [found("a1"), found("t1"), found("v1"), found("r1")].slice(
          0,
          F.COLLECTIONS.find((c) => c.id === id)?.itemCount ?? 4,
        ),
      },
      {
        collection: F.COLLECTIONS.find((c) => c.id === id) ?? (F.COLLECTIONS[0] as F.CollectionT),
        items: [],
      },
    ),
  updateCollection: (id) => ok(F.COLLECTIONS.find((c) => c.id === id) as F.CollectionT),
  deleteCollection: () => ok(undefined),
  itemCollections: (id) => ok(id === "a1" ? ["c1"] : []),
  setItemCollections: (_id, ids) => ok(ids),
  removeFromCollection: () => ok(undefined),
  addToCollection: () => ok(undefined),
  search: () => data({ results: F.SEARCH, meaning: true }, { results: [], meaning: true }),
  topics: () => ok({ topics: [] }),
  encyclopedia: () => data(F.ENCYCLOPEDIA, { kinds: [], topics: [], recent: [], total: 0 }),
  pageKinds: () => ok({ kinds: [] }),
  pages: () => data({ pages: F.PAGES, next: null }, { pages: [], next: null }),
  page: (id) =>
    data(id === F.TOPIC_PAGE.id ? F.TOPIC_PAGE : F.PAGE, {
      ...F.PAGE,
      body: "",
      citations: [],
      links: [],
      comments: [],
    }),
  commentOnPage: () => fail(),
  replyToComment: () => fail(),
  webmcpSave: () => fail(),
  webmcpHighlight: () => fail(),
  webmcpNote: () => fail(),
  webmcpComment: () => fail(),
  webmcpAsk: () => fail(),
  librarianRuns: () =>
    data(F.LIBRARIAN_RUNS, {
      runs: [],
      last30Days: {
        runs: 0,
        items: 0,
        support: null,
        unsupported: 0,
      },
    }),
  memories: () => data({ memories: F.OWNER_MEMORIES }, { memories: [] }),
  addMemory: () => fail(),
  updateMemory: () => fail(),
  deleteMemory: () => fail(),
  pushKey: () => ok({ publicKey: "BDemoKeyForTheScreensHarnessOnly", apps: true }),
  pushDevices: () => data({ devices: F.PUSH_DEVICES }, { devices: [] }),
  openedPage: async () => {},
  reportClientError: async () => {},
  addPushDevice: () => fail(),
  removePushDevice: () => fail(),
  testPushDevice: () => ok({ delivered: true, status: 201 }),
  connectors: () => ok({ connectors: F.CONNECTORS }),
  sources: () => data({ sources: F.SOURCES }, { sources: [] }),
  subscribe: () => fail(),
  // A site with a feed of posts, one of links that is followed already, and one of comments.
  discoverSources: (_kind, settings) =>
    ok(settings.url?.includes("no-feed") ? { problem: null, sources: [] } : F.DISCOVERY),
  // A site with no feed, and the one made of its page.
  makeSource: () => ok(F.MADE),
  // A feed's own address, and a site's front page that names one (decision 851).
  checkLinks: (urls) =>
    ok({
      links: urls.map((url) => {
        const { pathname } = new URL(url);
        const self = /feed|rss|atom/.test(pathname);
        return {
          url,
          source:
            self || pathname === "/"
              ? {
                  kind: "feed",
                  label: "Feed",
                  title: self ? "Field Notes on Software" : "Ink & Switch",
                  settings: { address: self ? url : new URL("/feed.xml", url).href },
                  self,
                }
              : null,
        };
      }),
    }),
  unsubscribe: () => ok(undefined),
  checkSource: () => ok(undefined),
  entries: (query = {}) => {
    const inFolder = (sourceId: string) =>
      F.SOURCES.find((s) => s.id === sourceId)?.folder === query.folder;
    const entries = F.ENTRIES.filter(
      (e) =>
        (!query.source || e.sourceId === query.source) &&
        (!query.folder || inFolder(e.sourceId)) &&
        (query.view === "unread"
          ? e.readAt === null
          : query.view === "saved"
            ? e.state === "saved"
            : true),
    );
    return data({ entries, next: null, asOf: Date.UTC(2026, 11, 9) }, { entries: [], next: null });
  },
  saveEntry: () => fail(),
  entry: (id) => {
    const found =
      F.ENTRIES.find((e) => e.id === id) ??
      (id === "en9" && F.ENTRIES[0]
        ? { ...F.ENTRIES[0], id, title: "Datasette 1.0 is out", state: "expired" as const }
        : undefined);
    return found ? data(found, found) : Promise.reject(new ApiError(404, NOT_THERE));
  },
  // en9 has expired while it was open.
  entryContent: (id, origin = "auto") =>
    id === "en9"
      ? Promise.reject(new ApiError(410, "this entry has expired"))
      : state === "loading"
        ? never()
        : state === "error"
          ? fail()
          : ok(F.entryContent(id, origin)),
  markEntryRead: (id, read) => {
    const found = F.ENTRIES.find((e) => e.id === id) ?? F.ENTRIES[0];
    if (!found) return fail();
    return ok({ ...found, readAt: read ? F.NOW : null });
  },
  markAllRead: () => ok({ marked: 3 }),
  updateSource: () => fail(),
  importSources: () =>
    ok({
      sources: [
        {
          address: "https://jvns.ca/atom.xml",
          title: "Julia Evans",
          outcome: "added",
          reason: null,
          sourceId: "src9",
        },
        {
          address: "https://simonwillison.net/atom/everything/",
          title: "Simon Willison’s Weblog",
          outcome: "subscribed",
          reason: null,
          sourceId: "src1",
        },
        {
          address: "feed://old.example.org/rss",
          title: "Old blog",
          outcome: "refused",
          reason: "Feed or site address must be a web address",
          sourceId: null,
        },
      ],
    }),
  exportSources: () => fail(),
  activity: (_before, only = {}) =>
    data(
      {
        activities: F.ACTIVITY.filter(
          (a) =>
            (!only.role || a.role === only.role) &&
            (!only.about ||
              (only.about === "library"
                ? !Object.values(ACTIVITY_TARGETS).flat().includes(a.targetType)
                : ACTIVITY_TARGETS[only.about].includes(a.targetType))),
        ),
        next: null,
      },
      { activities: [], next: null },
    ),
  undo: () => fail(),
  bulletin: (options) =>
    data(
      { cards: options?.history ? F.PAST_CARDS : boardCards(), next: null },
      { cards: [], next: null },
    ),
  markCardsSeen: (ids) => {
    const fresh = boardCards().filter((c) => c.state === "new" && ids.includes(c.id));
    for (const c of fresh) seenCards.add(c.id);
    return ok({ seen: fresh.length });
  },
  actOnCard: () => fail(),
  dismissCard: () => fail(),
  chat: () => data({ messages: F.CHAT, keepDays: 7 }, { messages: [], keepDays: 7 }),
  sendChat: (body) => ok(F.chatSent(body)),
  // An answer being written stays as it is: the screen shows the Librarian at work.
  followAnswer: () => never(),
  saveAnswer: () => fail(),
  // The member's Librarian is resting (`member`): the one line a member sees of fair use.
  membership: () =>
    state === "member"
      ? ok({ ...F.MEMBERSHIP, rest: { until: Date.UTC(2027, 0, 1) } })
      : data(F.MEMBERSHIP, F.MEMBERSHIP),
  updateMembership: () => ok(F.MEMBERSHIP),
  leave: () => fail(),
  accountEmail: () =>
    ok(
      state === "empty"
        ? { email: null, verified: false, pending: null }
        : state === "member"
          ? { ...F.ACCOUNT_EMAIL, pending: "david@new.example.com" }
          : F.ACCOUNT_EMAIL,
    ),
  changeEmail: () => fail(),
  confirmEmail: () => ok({ email: F.ACCOUNT_EMAIL.email as string }),
  // The admin's two passkeys (`ready`); a member's two passkeys and Google account (`member`); a
  // new member's one passkey, which cannot be removed (`empty`); a member who signs in with
  // Google alone (`google`).
  signInWays: () =>
    ok(
      state === "empty"
        ? {
            ...F.SIGN_IN_WAYS,
            passkeys: F.SIGN_IN_WAYS.passkeys.slice(0, 1),
            googleOffered: true,
          }
        : state === "member"
          ? { ...F.SIGN_IN_WAYS, google: F.GOOGLE_WAY, googleOffered: true }
          : state === "google"
            ? { passkeys: [], google: F.GOOGLE_WAY, googleOffered: true, check: "google" as const }
            : F.SIGN_IN_WAYS,
    ),
  // An account that signs in with Google alone confirms with Google before a change.
  addPasskey: () =>
    state === "google"
      ? Promise.reject(
          new ApiError(403, "Continue with Google again to change the ways you sign in."),
        )
      : fail(),
  removePasskey: () => fail(),
  // Two extensions connected, the newest first; none for a new member.
  extensionConnections: () => ok({ connections: state === "empty" ? [] : F.EXTENSION_CONNECTIONS }),
  disconnectExtension: () => ok({ connections: F.EXTENSION_CONNECTIONS.slice(1) }),
  removeGoogle: () => fail(),
  myInvites: () => ok(state === "empty" ? { invites: [], left: 3 } : F.MY_INVITES),
  sendInvite: () => fail(),
  withdrawInvite: () => fail(),
  membershipCard: () => ok(F.MEMBERSHIP_CARD),
  interests: () => ok({ interests: state === "empty" ? [] : F.INTERESTS }),
  correctInterest: () => fail(),
  pitches: () => data({ pitches: F.PITCHES }, { pitches: [] }),
  dismissPitch: () => fail(),
  requestDraft: () => fail(),
  drafts: () => data({ drafts: F.DRAFTS }, { drafts: [] }),
  draft: (id) => {
    const draft = { ...(F.DRAFTS[0] as F.DraftT), id };
    // The version another device wrote, once this page's save was refused for it.
    if (localStorage.getItem("screens.draft") === "elsewhere" && id !== "dr9")
      Object.assign(draft, { body: "Written on the phone.", updatedAt: draft.updatedAt + 1 });
    return data(draft, draft);
  },
  createDraft: (made) =>
    ok({ ...(F.DRAFTS[0] as F.DraftT), ...made, topic: made.topic ?? "", id: "dr9" }),
  // A draft whose save fails, or that was changed elsewhere since it was read (#934).
  updateDraft: (id, { basedOn: _, ...words }) => {
    const answers = id === "dr9" ? null : localStorage.getItem("screens.draft");
    if (answers === "fails") return Promise.reject(new ApiError(500, NO_ANSWER));
    if (answers === "elsewhere") return Promise.reject(new ApiError(409, NOT_THERE));
    return ok({ ...(F.DRAFTS[0] as F.DraftT), ...(words as Partial<F.DraftT>), id });
  },
  deleteDraft: () => ok(undefined),
  publishDraft: () => fail(),
  // An invitation makes a new account; `#invite=demo-account` is a link back into one.
  inviteLink: () => ok({ account: window.location.hash.endsWith("-account") ? "David" : null }),
  register: () => fail(),
  recover: () => ok(undefined),
  signUp: () => ok(undefined),
  // The admin turned signing in with Google on, so the card and the invite page offer it. The
  // password is there only while the App Store's reviewer has a way in (`?review`).
  signInOffer: () =>
    ok({ google: true, password: window.location.search === "?review", signUp: true }),
  reviewSignIn: () => fail(),
  googleStart: () => fail(),
  signIn: () =>
    state === "leaving"
      ? Promise.reject(
          new ApiError(
            409,
            "You deleted this account. It will be gone for good on 8 January 2027. Until then you can keep it.",
          ),
        )
      : fail(),
  signOut: () => ok(undefined),
};
