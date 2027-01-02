/**
 * What is sent to each route of the contract that takes a body or needs a query, pointing at
 * the things of the library it is given (`isolation.test.ts`, where Bob sends them for Alice's
 * things, and `door.test.ts`, where a member sends them for their own).
 */
import { addressOf, CANARY, type Library } from "./isolation-seed";

/** How Bob's call must end. */
export type Outcome =
  /** Alice's thing is named and Bob is told it does not exist. */
  | "not found"
  /** The call names nothing of Alice's: it may succeed, on Bob's own library. */
  | "own";

/**
 * The body Bob sends to each route that takes one, pointing at Alice's things wherever the body
 * can name a thing. A new route with a body needs a line here.
 */
export const BODIES: Record<
  string,
  (a: Library) => { body: unknown; outcome?: Outcome; query?: string }
> = {
  save: () => ({ body: { url: "https://example.com/bobs-own" } }),
  // Goes to the log and to no library.
  reportAppFaults: () => ({
    body: {
      faults: [{ kind: "library", place: "anew", frame: "", version: "1.0", build: "12" }],
    },
  }),
  reportClientError: () => ({ body: { kind: "TypeError", place: "/items/$itemId", frame: "" } }),
  putAnnouncementAway: () => ({ body: { id: "no-such-message" } }),
  askDataRequest: () => ({ body: { kind: "access", words: "" } }),
  // Reads the links and keeps nothing: there is nothing of Alice's to point at.
  checkLinks: () => ({ body: { urls: ["https://example.com/bobs-own"] } }),
  // Reads a site and keeps nothing: there is nothing of Alice's to point at. That a feed she
  // follows is not called followed to Bob is in link-check.test.ts.
  discoverSources: () => ({
    body: { kind: "feed", settings: { address: "https://example.com/bobs-own" } },
  }),
  // Makes a feed of a public page, by a Worker that is never told who asked.
  makeSource: () => ({
    body: { kind: "feed", settings: { address: "https://example.com/bobs-own" } },
  }),
  // Empties Bob's own Deleted: what Alice deleted is not named, and stays (deletion.test.ts).
  emptyDeleted: () => ({ body: { upTo: Date.now() + 86_400_000 } }),
  upload: () => ({ body: null }),
  updateItem: () => ({ body: { doNotProcess: true } }),
  moveToShelf: () => ({ body: { shelf: "reference" } }),
  // Alice's page is not Bob's to share with the admin.
  reportItem: () => ({ body: { note: "Bob's words" } }),
  saveProgress: () => ({ body: { fraction: 0.5 } }),
  createHighlight: () => ({ body: { quote: "Paragraph 1", prefix: "", suffix: "" } }),
  createCapture: () => ({ body: { kind: "image", source: "https://example.com/picture.png" } }),
  requestBlockTranscript: () => ({ body: { src: `https://media.example/${CANARY}.mp3` } }),
  savePlace: () => ({
    body: { src: `https://media.example/${CANARY}.mp3`, at: 60, duration: 3600 },
  }),
  addNote: (a) => ({
    body: { targetType: "item", targetId: a.item, body: "Bob's note" },
    outcome: "not found",
  }),
  editNote: () => ({ body: { body: "Bob's words" } }),
  createCollection: () => ({ body: { name: "Bob's own" } }),
  updateCollection: () => ({ body: { name: "Bob's name" } }),
  addToCollection: (a) => ({ body: { itemId: a.item } }),
  setItemCollections: (a) => ({ body: { collectionIds: [a.collection] } }),
  updateLink: () => ({ body: { dismissed: true } }),
  commentOnPage: () => ({ body: { kind: "question", body: "Bob's comment" } }),
  replyToComment: () => ({ body: { body: "Bob's reply" } }),
  subscribe: () => ({
    body: { kind: "rss", address: "https://example.com/bob.xml", settings: {} },
  }),
  updateFolder: () => ({ body: { folder: "Alice's folder", name: "Bob's" }, outcome: "not found" }),
  checkSources: (a) => ({ body: { source: a.source }, outcome: "not found" }),
  importSources: () => ({ body: null }),
  updateSource: () => ({ body: { name: "Bob's name" } }),
  markAllRead: (a) => ({ body: { source: a.source, before: Date.now() + 86_400_000 } }),
  markEntryRead: () => ({ body: { read: true } }),
  markCardsSeen: (a) => ({ body: { ids: [a.card] } }),
  actOnCard: () => ({ body: { action: "done" } }),
  sendChat: () => ({ body: { body: `What do I hold about ${CANARY}?` } }),
  updateMembership: () => ({ body: { notes: "Bob's notes" } }),
  // Alice's name closes no account from Bob's session: not hers, and not his.
  leaveMembership: () => ({ body: { name: "Alice" } }),
  // Alice's address is not Bob's to take, and he learns nothing by asking or by inviting it.
  changeEmail: (a) => ({ body: { email: addressOf(a) } }),
  sendInvite: (a) => ({ body: { email: addressOf(a) } }),
  // A challenge that is not Bob's own adds no passkey to anyone.
  addPasskey: () => ({ body: { challengeId: "not-bobs", response: {} } }),
  correctInterest: () => ({ body: { kind: "topic", key: "bob", correction: 1 } }),
  addMemory: () => ({ body: { kind: "fact", body: "Bob likes maps" } }),
  updateMemory: () => ({ body: { body: "Bob's memory" } }),
  createDraft: () => ({ body: { format: "article", title: "Bob's own draft" } }),
  updateDraft: () => ({ body: { title: "Bob's draft" } }),
  publishDraft: () => ({ body: { url: "https://example.com/bob" } }),
  webmcpSave: () => ({ body: { url: "https://example.com/bobs-webmcp", reason: "test" } }),
  webmcpHighlight: () => ({ body: { quote: "Paragraph 1", reason: "test" } }),
  webmcpNote: () => ({ body: { body: "Bob's note", reason: "test" } }),
  webmcpComment: () => ({ body: { kind: "question", body: "Bob's comment", reason: "test" } }),
  webmcpAsk: () => ({ body: { question: `What do I hold about ${CANARY}?` } }),
  addPushDevice: () => ({
    body: {
      endpoint: "https://fcm.googleapis.com/fcm/send/bob",
      keys: { p256dh: "BObs", auth: "bobs" },
      timeZone: "Europe/Brussels",
      name: "Bob's phone",
    },
  }),
  addPushApp: () => ({
    body: {
      token: "b0b0".repeat(16),
      service: "production",
      timeZone: "Europe/Brussels",
      name: "The app on Bob's phone",
    },
  }),
};

/** Routes whose query Bob points at Alice's things. */
export const QUERIES: Record<string, (a: Library) => string> = {
  search: () => `?q=${CANARY}`,
  listItems: (a) => `?collection=${a.collection}`,
  entries: (a) => `?source=${a.source}`,
  pages: () => `?q=${CANARY}`,
  changes: () => "?cursor=0",
  deleteItem: () => "?permanently=true",
  entryContent: () => "?fetch=false",
};
