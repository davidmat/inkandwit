/**
 * The web app's calls to the Library API, all through the generated client in
 * `@library/api-client` (decision 204): no other module calls the API. Answers are checked
 * against the contract's schemas, which also fill in their defaults.
 */
import { ApiError, createClient, unwrap } from "@library/api-client";
import {
  AccountEmail,
  Activity,
  ActivityList,
  type ActivityQuery,
  type AiSetting,
  AiSettings,
  type AiWorkload,
  type AskDataRequest,
  Card,
  CardActed,
  CardList,
  CardsMarkedSeen,
  ChatHistory,
  ChatMessage,
  ChatSaved,
  ChatSent,
  Collection,
  CollectionDetail,
  CollectionList,
  type CollectionUpdate,
  ConnectorList,
  type CreateCapture,
  type CreateComment,
  type CreateDraft,
  CreatedInvite,
  type CreateHighlight,
  type CreateInvite,
  type CreateNote,
  DataRequest,
  DataRequestList,
  Draft,
  DraftList,
  type DraftUpdate,
  EmailConfirmed,
  EncyclopediaIndex,
  Entry,
  EntryContent,
  EntryList,
  type EntryQuery,
  EntrySaved,
  ExportPlan,
  ExtensionConnections,
  type GoogleStart,
  GoogleStarted,
  Health,
  type Highlight,
  HighlightCreated,
  Interest,
  type InterestKind,
  InterestProfile,
  Invite,
  InviteLink,
  InviteList,
  Item,
  ItemCollections,
  ItemContent,
  ItemEnrichment,
  ItemHighlights,
  ItemList,
  ItemMedia,
  type ItemReport,
  ItemReportState,
  type ItemType,
  type ItemUpdate,
  JobList,
  type JobName,
  JobRun,
  Leaving,
  LibrarianAnswer,
  LibrarianRunList,
  LinkChecks,
  LinkList,
  type ListedCollection,
  type MarkAllRead,
  MarkedRead,
  Me,
  Membership,
  MembershipCard,
  type MembershipUpdate,
  MyInvites,
  type NewOwnerMemory,
  type NewPushDevice,
  Note,
  OwnerMemory,
  OwnerMemoryList,
  type OwnerMemoryUpdate,
  Page,
  PageComment,
  PageKindList,
  PageList,
  type PageListQuery,
  PdfLayout,
  Pitch,
  PitchList,
  type PlaceUpdate,
  type ProgressUpdate,
  PushDevice,
  PushDeviceList,
  PushKey,
  PushTest,
  SaveResponse,
  type SearchQuery,
  SearchResponse,
  Setup,
  type Shelf,
  ShelfCounts,
  SignInOffer,
  SignInWays,
  Source,
  SourceDiscovery,
  SourceImport,
  SourceList,
  type SourceUpdate,
  TopicList,
  UpNext,
  type WebMcpComment,
  WebMcpCommented,
  type WebMcpHighlight,
  WebMcpHighlighted,
  type WebMcpNote,
  WebMcpNoted,
  type WebMcpSave,
  WebMcpSaved,
  WebSearchTrial,
} from "@library/schema";
import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";

import { plainAnswer, UNREACHABLE } from "./failures";
import { OFFLINE_MESSAGE } from "./offline-rules";
import type { OutboxControl } from "./outbox-api";

export { ApiError };

/** What a change says when it cannot reach the API and is not one the outbox keeps. */
export const OFFLINE_CHANGE = "You are offline. This needs the network.";

/** The one way out to the network for the outbox (`outbox.ts`), which sends what it kept. */
export const network = (request: Request) => fetch(request);

export interface Api {
  /** The outbox the changes go through (decision 484); stand-in APIs have none. */
  outbox?: OutboxControl;
  me(): Promise<Me | null>;
  /** Where the Chrome extension and the connector for an assistant are found (decision 848). */
  setup(): Promise<Setup>;
  /**
   * Asks for an item, its content and its highlights ahead of the reader, which takes the answers
   * if it opens within a few seconds (decision 411). Stand-in APIs can leave it out.
   */
  prefetchItem?(id: string): void;
  /** Uploads a PDF or EPUB file. */
  upload(file: File): Promise<SaveResponse>;
  /** The player, transcript state and visual pass of a video or audio item. */
  media(id: string): Promise<ItemMedia>;
  /** Asks for an item's transcript (again). */
  requestTranscript(id: string): Promise<void>;
  /** Asks for the transcript of a video or a recording in an item's text, by its address. */
  requestBlockTranscript(id: string, src: string): Promise<void>;
  /** Asks for the visual pass over a video. */
  requestVisualPass(id: string): Promise<void>;
  /** Where a PDF's text is on its pages. */
  layout(id: string): Promise<PdfLayout>;
  /** An item's stored file (a PDF's original). */
  file(id: string): Promise<ArrayBuffer>;
  /** The API's commit and environment (`GET /health`). */
  health(): Promise<Health>;
  /** One shelf, every shelf (All, without `shelf`) or Deleted; newest save first. */
  listItems(page?: {
    limit?: number;
    before?: string;
    shelf?: Shelf;
    type?: ItemType;
    collection?: string;
    view?: "deleted";
  }): Promise<{ items: Item[]; next: string | null }>;
  /** How many items each Library view holds. */
  shelves(): Promise<ShelfCounts>;
  /** The five highest-ranked Reading items, each with a reason. */
  upNext(): Promise<UpNext>;
  /** Done, Archive (the Stacks), Keep as reference or Back to Reading. */
  moveToShelf(id: string, shelf: Shelf): Promise<Item>;
  /** Moves an item to Deleted, where it can be restored. */
  deleteItem(id: string): Promise<void>;
  /** Brings an item back from Deleted. */
  restoreItem(id: string): Promise<Item>;
  /** Deletes an item in Deleted for good. */
  deleteItemPermanently(id: string): Promise<void>;
  /** The item's share with the admin (Report a problem); null while it is not shared. */
  itemReport(id: string): Promise<ItemReport | null>;
  /** Shares the item with the admin for thirty days, with what is wrong with it. */
  reportItem(id: string, note: string): Promise<ItemReport>;
  /** Stops sharing the item with the admin. */
  stopItemReport(id: string): Promise<void>;
  save(url: string): Promise<SaveResponse>;
  getItem(id: string): Promise<Item>;
  getContent(id: string): Promise<ItemContent>;
  /** `keepalive` lets the request finish while the page unloads. */
  saveProgress(id: string, update: ProgressUpdate, keepalive?: boolean): Promise<Item>;
  /** Where the member is in a long video or recording of the item's body (decision 1055). */
  savePlace(id: string, place: PlaceUpdate): Promise<void>;
  /** Records the opening; a resurfaced Stacks item comes back to Reading. */
  opened(id: string): Promise<Item>;
  listHighlights(itemId: string): Promise<ItemHighlights>;
  createHighlight(
    itemId: string,
    highlight: CreateHighlight,
  ): Promise<{ highlight: Highlight; note: Note | null }>;
  /** Captures an image, a PDF region or a video moment (decision 217). */
  createCapture(
    itemId: string,
    capture: CreateCapture,
  ): Promise<{ highlight: Highlight; note: Note | null }>;
  /** What the member asked about their data, with the answers (decision 966). */
  dataRequests(): Promise<DataRequestList>;
  askDataRequest(asked: AskDataRequest): Promise<DataRequest>;
  /** The archives that hold everything the library keeps (decision 965). */
  exportPlan(): Promise<ExportPlan>;
  /** Where one of them is downloaded from, for a link. */
  exportUrl(part: string): string;
  /** Where a capture's stored image is served, for an `<img>`. */
  captureMediaUrl(highlightId: string): string;
  deleteHighlight(id: string): Promise<void>;
  addNote(note: CreateNote): Promise<Note>;
  editNote(id: string, body: string): Promise<Note>;
  deleteNote(id: string): Promise<void>;
  updateItem(id: string, update: ItemUpdate): Promise<Item>;
  getEnrichment(id: string): Promise<ItemEnrichment>;
  itemLinks(id: string): Promise<LinkList>;
  dismissLink(id: string): Promise<void>;
  /** Collections, most recently used first; for an item, with up to three that fit it. */
  listCollections(
    forItem?: string,
  ): Promise<{ collections: ListedCollection[]; suggested?: string[] }>;
  createCollection(name: string): Promise<Collection>;
  getCollection(id: string): Promise<CollectionDetail>;
  updateCollection(id: string, update: CollectionUpdate): Promise<Collection>;
  deleteCollection(id: string): Promise<void>;
  itemCollections(itemId: string): Promise<string[]>;
  setItemCollections(itemId: string, collectionIds: string[]): Promise<string[]>;
  removeFromCollection(collectionId: string, itemId: string): Promise<void>;
  addToCollection(collectionId: string, itemId: string): Promise<void>;
  search(query: SearchQuery): Promise<SearchResponse>;
  topics(): Promise<TopicList>;
  /** The Encyclopedia's home: pages by kind and Topic, and the latest changes. */
  encyclopedia(): Promise<EncyclopediaIndex>;
  pageKinds(): Promise<PageKindList>;
  pages(query?: PageListQuery): Promise<PageList>;
  page(id: string): Promise<Page>;
  /** Comments on a passage or a whole page; the Librarian answers it. */
  commentOnPage(pageId: string, comment: CreateComment): Promise<PageComment>;
  /** Replies to a comment's thread, which reopens it. */
  replyToComment(commentId: string, body: string): Promise<PageComment>;
  librarianRuns(): Promise<LibrarianRunList>;
  /** What the Librarian knows about the owner (decision 325). */
  memories(): Promise<OwnerMemoryList>;
  addMemory(body: NewOwnerMemory): Promise<OwnerMemory>;
  updateMemory(id: string, body: OwnerMemoryUpdate): Promise<OwnerMemory>;
  deleteMemory(id: string): Promise<void>;
  /** The key a browser subscribes to pushes with (decision 528); null where pushes are not set up. */
  pushKey(): Promise<PushKey>;
  pushDevices(): Promise<PushDeviceList>;
  addPushDevice(body: NewPushDevice): Promise<PushDevice>;
  removePushDevice(id: string): Promise<void>;
  testPushDevice(id: string): Promise<PushTest>;
  webmcpSave(body: WebMcpSave): Promise<WebMcpSaved>;
  webmcpHighlight(itemId: string, body: WebMcpHighlight): Promise<WebMcpHighlighted>;
  webmcpNote(itemId: string, body: WebMcpNote): Promise<WebMcpNoted>;
  webmcpComment(pageId: string, body: WebMcpComment): Promise<WebMcpCommented>;
  webmcpAsk(question: string): Promise<LibrarianAnswer>;
  /** The kinds of source Periodicals can subscribe to, with their forms. */
  connectors(): Promise<ConnectorList>;
  sources(): Promise<SourceList>;
  subscribe(kind: string, settings: Record<string, string>): Promise<Source>;
  /** What each pasted link is, before Add saves it (decision 851). */
  checkLinks(urls: string[]): Promise<LinkChecks>;
  /** The sources an address leads to, to choose from before subscribing (decision 1010). */
  discoverSources(kind: string, settings: Record<string, string>): Promise<SourceDiscovery>;
  /** Makes a source of a page that leads to none, to look at before subscribing (decision 1012). */
  makeSource(kind: string, settings: Record<string, string>): Promise<SourceDiscovery>;
  unsubscribe(id: string): Promise<void>;
  checkSource(id: string): Promise<void>;
  entries(query?: Partial<EntryQuery>): Promise<EntryList>;
  /** Saves an entry as an item. */
  saveEntry(id: string): Promise<EntrySaved>;
  entry(id: string): Promise<Entry>;
  /** An entry's article as blocks: `auto` lets the source's content setting decide. */
  entryContent(id: string, origin?: "auto" | "feed" | "page"): Promise<EntryContent>;
  /** Marks an entry read or unread for the owner. */
  markEntryRead(id: string, read: boolean): Promise<Entry>;
  /** Marks a list's unread entries read, up to the newest one the list had loaded. */
  markAllRead(body: MarkAllRead): Promise<MarkedRead>;
  updateSource(id: string, update: SourceUpdate): Promise<Source>;
  /** Subscribes to every source in a connector's list file (OPML for feeds). */
  importSources(kind: string, file: File): Promise<SourceImport>;
  /** The subscriptions of one connector as its list file, to download. */
  exportSources(kind: string): Promise<{ blob: Blob; filename: string }>;
  /** What the Librarian did, newest first, each with its reason. */
  activity(before?: string, only?: Pick<ActivityQuery, "about" | "role">): Promise<ActivityList>;
  /** Undoes one action of the Librarian. */
  undo(id: string): Promise<Activity>;
  /** The Bulletin's board, or (`history`) the cards that left it. */
  bulletin(options?: { history?: boolean; before?: string }): Promise<CardList>;
  /** The board had these new cards on screen: they are seen, and counted as new no longer. */
  markCardsSeen(ids: string[]): Promise<CardsMarkedSeen>;
  /** Takes one of a card's actions (its `actions[].key`). */
  actOnCard(id: string, action: string): Promise<CardActed>;
  dismissCard(id: string): Promise<Card>;
  /** Chat with the Librarian: the last 7 days. */
  chat(): Promise<ChatHistory>;
  /** Says something to the Librarian, optionally about a card (Discuss). */
  sendChat(body: string, cardId?: string): Promise<ChatSent>;
  /**
   * Follows an answer as it is written (server-sent events), calling `onMessage` with each
   * version, and returns it once done or failed. Aborting `signal` closes the stream (#275).
   */
  followAnswer(
    id: string,
    onMessage: (message: ChatMessage) => void,
    signal?: AbortSignal,
  ): Promise<ChatMessage>;
  /** Saves an answer as an answer page in the Encyclopedia. */
  saveAnswer(id: string): Promise<ChatSaved>;
  /** The admin page's AI settings (admins only). */
  aiSettings(): Promise<AiSettings>;
  setAiSetting(workload: AiWorkload, setting: AiSetting): Promise<AiSettings>;
  resetAiSetting(workload: AiWorkload): Promise<AiSettings>;
  restartReembed(): Promise<AiSettings>;
  tryWebSearch(query: string): Promise<WebSearchTrial>;
  /** Invites (admins only): the link exists only in the answer to `createInvite`. */
  invites(): Promise<InviteList>;
  createInvite(body: CreateInvite): Promise<CreatedInvite>;
  revokeInvite(id: string): Promise<Invite>;
  /** Background jobs (admins only, decision 370): each with its last run. */
  jobs(): Promise<JobList>;
  /** Queues a run now; fails with 409 while one asked for is unfinished. */
  runJob(job: JobName): Promise<JobRun>;
  membership(): Promise<Membership>;
  membershipCard(): Promise<MembershipCard>;
  updateMembership(update: MembershipUpdate): Promise<Membership>;
  /**
   * Deletes the signed-in member's own account: it closes now and is gone for good after 30
   * days. `name` is the account's name, typed by the member.
   */
  leave(name: string): Promise<Leaving>;
  /** The account's e-mail address, whether it is confirmed, and one waiting to be. */
  accountEmail(): Promise<AccountEmail>;
  /**
   * Sends a confirmation link to an address. Fails with an `ApiError` of status 403 when no
   * passkey checked who is using the session in the last ten minutes: sign in again with
   * `verifyUser`, then retry.
   */
  changeEmail(email: string): Promise<AccountEmail>;
  /** Confirms an address with the token of its link. Needs no session. */
  confirmEmail(token: string): Promise<EmailConfirmed>;
  /** The account's ways to sign in: its passkeys. */
  signInWays(): Promise<SignInWays>;
  /**
   * Makes one more passkey for the account, on this device or in its passkey manager. Fails
   * with an `ApiError` of status 403 when no passkey checked who is using the session in the
   * last ten minutes: sign in again with `verifyUser`, then retry.
   */
  addPasskey(): Promise<SignInWays>;
  /** Removes a passkey while another way in remains; refused alike without a recent check. */
  removePasskey(id: string): Promise<SignInWays>;
  /** Removes the Google account that signs in to the account, while a passkey remains. */
  removeGoogle(): Promise<SignInWays>;
  /** The Chrome extensions connected to the account, newest first (#240). */
  extensionConnections(): Promise<ExtensionConnections>;
  /** Disconnects one of them: its session ends. Answers the ones left. */
  disconnectExtension(id: string): Promise<ExtensionConnections>;
  /** The invitations the member sent, and how many more they can send. */
  myInvites(): Promise<MyInvites>;
  sendInvite(email: string): Promise<MyInvites>;
  withdrawInvite(id: string): Promise<MyInvites>;
  /** The learned interest profile. */
  interests(): Promise<InterestProfile>;
  /** Corrects (or with null, clears the correction of) one line of the profile. */
  correctInterest(kind: InterestKind, key: string, correction: number | null): Promise<Interest>;
  /** The Writing desk: pitches the Librarian has checked. */
  pitches(): Promise<PitchList>;
  dismissPitch(id: string): Promise<Pitch>;
  /** Asks the Publicist for a pitch's starter draft and waits for it. */
  requestDraft(pitchId: string): Promise<Draft>;
  drafts(): Promise<DraftList>;
  draft(id: string): Promise<Draft>;
  createDraft(draft: CreateDraft): Promise<Draft>;
  updateDraft(id: string, update: DraftUpdate): Promise<Draft>;
  deleteDraft(id: string): Promise<void>;
  /** Marks a draft published with its link, or (null) takes that back. */
  publishDraft(id: string, url: string | null): Promise<Draft>;
  /**
   * What an invite link is for: a new account (`account` is null), or one more passkey for the
   * account it names, as a recovery link is. Fails with status 403 for a link that works no more.
   */
  inviteLink(inviteToken: string): Promise<InviteLink>;
  /** Makes a passkey with an invite link. `name` is the new account's; a link that names an
   * account takes none. */
  register(inviteToken: string, name?: string): Promise<Me>;
  /**
   * Asks for a link back into the account with this address. The answer is the same for every
   * address, so it says nothing about whether a message left.
   */
  recover(email: string): Promise<void>;
  /** What the sign-in card offers beside a passkey. Needs no session. */
  signInOffer(): Promise<SignInOffer>;
  /**
   * Begins a round trip to Google (decision 816) and answers the address at Google to send the
   * browser to. Google sends it back to the API, which sends it on to this app with what came of
   * it in `?google=` (`googleOutcome`). `add` fails with an `ApiError` of status 403 without a
   * recent check, as a passkey does.
   */
  googleStart(start: GoogleStart): Promise<string>;
  /**
   * Signs in with a passkey. `verifyUser` asks the passkey to check who is using it (fingerprint,
   * face or PIN) and fails when it did not: the step before the admin portal (decision 776).
   * `keepAccount` takes back the member's own deletion of the account, which signing in alone
   * answers with an `ApiError` of status 409 and the day it is deleted.
   */
  signIn(options?: { verifyUser?: boolean; keepAccount?: boolean }): Promise<Me>;
  signOut(): Promise<void>;
}

/**
 * A body typed from the contract's zod schemas, where an optional field may hold `undefined`, as
 * the generated client expects it: without. JSON leaves undefined fields out either way.
 */
type Defined<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]: Defined<Exclude<T[K], undefined>> }
    : T;
const json = <T>(value: T) => value as Defined<T>;

/** How long an answer asked for ahead of time is good for. */
export const PREFETCH_MS = 10_000;

export function createApi(
  baseUrl: string,
  webauthn = { startRegistration, startAuthentication },
  fetchImpl: (input: Request) => Promise<Response> = (input) => fetch(input),
): Api {
  // Answers asked for ahead of time, by URL. A screen's own GET takes one once; anything that
  // changes the library drops them all, so nothing taken can predate a change made here.
  // Opening an item is the exception: the reader sends it beside its first reads and merges
  // the shelf it answers with into the item, so it must not spoil the item it is opening.
  const warm = new Map<string, { at: number; response: Promise<Response> }>();
  // A read that got no answer at all says so in plain words (decision 906). With a service
  // worker the worker answers for a device that is offline; this is for where there is none.
  const unreachable = (error: unknown): never => {
    if (error instanceof TypeError)
      throw new ApiError(503, navigator.onLine === false ? OFFLINE_MESSAGE : UNREACHABLE);
    throw error;
  };
  const send = (request: Request) => {
    if (request.method !== "GET") {
      if (!new URL(request.url).pathname.endsWith("/opened")) warm.clear();
      // A change that cannot go out says that the app is offline (decision 484).
      return fetchImpl(request).then(plainAnswer, (error: unknown) => {
        if (error instanceof TypeError) throw new ApiError(503, OFFLINE_CHANGE);
        throw error;
      });
    }
    const ahead = warm.get(request.url);
    warm.delete(request.url);
    if (ahead && Date.now() - ahead.at < PREFETCH_MS)
      return ahead.response.catch(() => fetchImpl(request)).then(plainAnswer, unreachable);
    return fetchImpl(request).then(plainAnswer, unreachable);
  };
  const ask = (request: Request) => {
    const ahead = warm.get(request.url);
    if (ahead && Date.now() - ahead.at < PREFETCH_MS) return ahead.response.then((r) => r.clone());
    const response = fetchImpl(request);
    warm.set(request.url, { at: Date.now(), response });
    return response.then((r) => r.clone());
  };
  const client = createClient(baseUrl, { fetch: send });
  const id = (value: string) => ({ params: { path: { id: value } } });

  return {
    prefetchItem(itemId) {
      const ahead = { ...id(itemId), fetch: ask };
      for (const call of [
        client.GET("/items/{id}", ahead),
        client.GET("/items/{id}/content", ahead),
        client.GET("/items/{id}/highlights", ahead),
      ])
        call.catch(() => {});
    },
    async health() {
      return Health.parse(await unwrap(client.GET("/health")));
    },
    async upload(file) {
      const type =
        file.type || (/\.epub$/i.test(file.name) ? "application/epub+zip" : "application/pdf");
      return SaveResponse.parse(
        await unwrap(
          client.POST("/uploads", {
            params: { query: { name: file.name } },
            body: file as unknown as string,
            bodySerializer: (body) => body,
            headers: { "Content-Type": type },
          }),
        ),
      );
    },
    async media(itemId) {
      return ItemMedia.parse(await unwrap(client.GET("/items/{id}/media", id(itemId))));
    },
    async requestTranscript(itemId) {
      await unwrap(client.POST("/items/{id}/transcript", id(itemId)));
    },
    async requestBlockTranscript(itemId, src) {
      await unwrap(client.POST("/items/{id}/media/transcript", { ...id(itemId), body: { src } }));
    },
    async requestVisualPass(itemId) {
      await unwrap(client.POST("/items/{id}/visual-pass", id(itemId)));
    },
    async layout(itemId) {
      return PdfLayout.parse(await unwrap(client.GET("/items/{id}/layout", id(itemId))));
    },
    async file(itemId) {
      return unwrap(client.GET("/items/{id}/file", { ...id(itemId), parseAs: "arrayBuffer" }));
    },
    async me() {
      try {
        return Me.parse(await unwrap(client.GET("/me")));
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    async setup() {
      return Setup.parse(await unwrap(client.GET("/setup")));
    },
    async listItems(page = {}) {
      return ItemList.parse(await unwrap(client.GET("/items", { params: { query: page } })));
    },
    async shelves() {
      return ShelfCounts.parse(await unwrap(client.GET("/shelves")));
    },
    async upNext() {
      return UpNext.parse(await unwrap(client.GET("/up-next")));
    },
    async moveToShelf(itemId, shelf) {
      return Item.parse(
        await unwrap(client.PUT("/items/{id}/shelf", { ...id(itemId), body: { shelf } })),
      );
    },
    async save(url) {
      return SaveResponse.parse(await unwrap(client.POST("/items", { body: { url } })));
    },
    async getItem(itemId) {
      return Item.parse(await unwrap(client.GET("/items/{id}", id(itemId))));
    },
    async getContent(itemId) {
      return ItemContent.parse(await unwrap(client.GET("/items/{id}/content", id(itemId))));
    },
    async saveProgress(itemId, update, keepalive = false) {
      return Item.parse(
        await unwrap(
          client.PUT("/items/{id}/progress", { ...id(itemId), body: json(update), keepalive }),
        ),
      );
    },
    async savePlace(itemId, place) {
      await unwrap(client.PUT("/items/{id}/media/place", { ...id(itemId), body: json(place) }));
    },
    async opened(itemId) {
      return Item.parse(await unwrap(client.POST("/items/{id}/opened", id(itemId))));
    },
    async listHighlights(itemId) {
      return ItemHighlights.parse(await unwrap(client.GET("/items/{id}/highlights", id(itemId))));
    },
    async createHighlight(itemId, highlight) {
      return HighlightCreated.parse(
        await unwrap(
          client.POST("/items/{id}/highlights", { ...id(itemId), body: json(highlight) }),
        ),
      );
    },
    async createCapture(itemId, capture) {
      return HighlightCreated.parse(
        await unwrap(client.POST("/items/{id}/captures", { ...id(itemId), body: json(capture) })),
      );
    },
    async dataRequests() {
      return DataRequestList.parse(await unwrap(client.GET("/membership/data-requests")));
    },
    async askDataRequest(asked) {
      return DataRequest.parse(
        await unwrap(client.POST("/membership/data-requests", { body: json(asked) })),
      );
    },
    async exportPlan() {
      return ExportPlan.parse(await unwrap(client.GET("/membership/export")));
    },
    exportUrl(part) {
      return `${baseUrl.replace(/\/$/, "")}/membership/export/archive?part=${encodeURIComponent(part)}`;
    },
    captureMediaUrl(highlightId) {
      return `${baseUrl.replace(/\/$/, "")}/highlights/${encodeURIComponent(highlightId)}/media`;
    },
    async deleteItem(itemId) {
      await unwrap(client.DELETE("/items/{id}", id(itemId)));
    },
    async restoreItem(itemId) {
      return Item.parse(await unwrap(client.POST("/items/{id}/restore", id(itemId))));
    },
    async deleteItemPermanently(itemId) {
      await unwrap(
        client.DELETE("/items/{id}", {
          params: { path: { id: itemId }, query: { permanently: "true" } },
        }),
      );
    },
    async itemReport(itemId) {
      return ItemReportState.parse(await unwrap(client.GET("/items/{id}/report", id(itemId))))
        .report;
    },
    async reportItem(itemId, note) {
      const { report } = ItemReportState.parse(
        await unwrap(client.POST("/items/{id}/report", { ...id(itemId), body: { note } })),
      );
      if (!report) throw new Error("The page was not shared.");
      return report;
    },
    async stopItemReport(itemId) {
      await unwrap(client.DELETE("/items/{id}/report", id(itemId)));
    },
    async deleteHighlight(highlightId) {
      await unwrap(client.DELETE("/highlights/{id}", id(highlightId)));
    },
    async addNote(note) {
      return Note.parse(await unwrap(client.POST("/notes", { body: json(note) })));
    },
    async editNote(noteId, body) {
      return Note.parse(
        await unwrap(client.PATCH("/notes/{id}", { ...id(noteId), body: { body } })),
      );
    },
    async deleteNote(noteId) {
      await unwrap(client.DELETE("/notes/{id}", id(noteId)));
    },
    async updateItem(itemId, update) {
      return Item.parse(
        await unwrap(client.PATCH("/items/{id}", { ...id(itemId), body: json(update) })),
      );
    },
    async getEnrichment(itemId) {
      return ItemEnrichment.parse(await unwrap(client.GET("/items/{id}/enrichment", id(itemId))));
    },
    async itemLinks(itemId) {
      return LinkList.parse(await unwrap(client.GET("/items/{id}/links", id(itemId))));
    },
    async dismissLink(linkId) {
      await unwrap(client.PATCH("/links/{id}", { ...id(linkId), body: { dismissed: true } }));
    },
    async listCollections(forItem) {
      return CollectionList.parse(
        await unwrap(
          client.GET("/collections", { params: { query: forItem ? { for: forItem } : {} } }),
        ),
      );
    },
    async createCollection(name) {
      return Collection.parse(await unwrap(client.POST("/collections", { body: { name } })));
    },
    async getCollection(collectionId) {
      return CollectionDetail.parse(
        await unwrap(client.GET("/collections/{id}", id(collectionId))),
      );
    },
    async updateCollection(collectionId, update) {
      return Collection.parse(
        await unwrap(
          client.PATCH("/collections/{id}", { ...id(collectionId), body: json(update) }),
        ),
      );
    },
    async deleteCollection(collectionId) {
      await unwrap(client.DELETE("/collections/{id}", id(collectionId)));
    },
    async addToCollection(collectionId, itemId) {
      await unwrap(
        client.POST("/collections/{id}/items", { ...id(collectionId), body: { itemId } }),
      );
    },
    async itemCollections(itemId) {
      return ItemCollections.parse(await unwrap(client.GET("/items/{id}/collections", id(itemId))))
        .collectionIds;
    },
    async setItemCollections(itemId, collectionIds) {
      return ItemCollections.parse(
        await unwrap(
          client.PUT("/items/{id}/collections", { ...id(itemId), body: { collectionIds } }),
        ),
      ).collectionIds;
    },
    async removeFromCollection(collectionId, itemId) {
      await unwrap(
        client.DELETE("/collections/{id}/items/{itemId}", {
          params: { path: { id: collectionId, itemId } },
        }),
      );
    },
    async search(query) {
      const params = Object.fromEntries(
        Object.entries(query).filter(([, value]) => value !== undefined && value !== ""),
      ) as Defined<typeof query> & { limit?: number };
      return SearchResponse.parse(
        await unwrap(client.GET("/search", { params: { query: params } })),
      );
    },
    async topics() {
      return TopicList.parse(await unwrap(client.GET("/topics")));
    },
    async encyclopedia() {
      return EncyclopediaIndex.parse(await unwrap(client.GET("/encyclopedia")));
    },
    async pageKinds() {
      return PageKindList.parse(await unwrap(client.GET("/page-kinds")));
    },
    async pages(query = {}) {
      const params = Object.fromEntries(
        Object.entries(query).filter(([, value]) => value !== undefined && value !== ""),
      ) as Defined<typeof query> & { limit?: number };
      return PageList.parse(await unwrap(client.GET("/pages", { params: { query: params } })));
    },
    async page(pageId) {
      return Page.parse(await unwrap(client.GET("/pages/{id}", id(pageId))));
    },
    async commentOnPage(pageId, comment) {
      return PageComment.parse(
        await unwrap(client.POST("/pages/{id}/comments", { ...id(pageId), body: json(comment) })),
      );
    },
    async replyToComment(commentId, body) {
      return PageComment.parse(
        await unwrap(client.POST("/comments/{id}/replies", { ...id(commentId), body: { body } })),
      );
    },
    async webmcpSave(body) {
      return WebMcpSaved.parse(await unwrap(client.POST("/webmcp/items", { body: json(body) })));
    },
    async webmcpHighlight(itemId, body) {
      return WebMcpHighlighted.parse(
        await unwrap(
          client.POST("/webmcp/items/{id}/highlights", { ...id(itemId), body: json(body) }),
        ),
      );
    },
    async webmcpNote(itemId, body) {
      return WebMcpNoted.parse(
        await unwrap(client.POST("/webmcp/items/{id}/notes", { ...id(itemId), body: json(body) })),
      );
    },
    async webmcpComment(pageId, body) {
      return WebMcpCommented.parse(
        await unwrap(
          client.POST("/webmcp/pages/{id}/comments", { ...id(pageId), body: json(body) }),
        ),
      );
    },
    async webmcpAsk(question) {
      return LibrarianAnswer.parse(
        await unwrap(client.POST("/webmcp/ask", { body: json({ question }) })),
      );
    },
    async librarianRuns() {
      return LibrarianRunList.parse(await unwrap(client.GET("/librarian/runs")));
    },
    async memories() {
      return OwnerMemoryList.parse(await unwrap(client.GET("/memories")));
    },
    async addMemory(body) {
      return OwnerMemory.parse(await unwrap(client.POST("/memories", { body: json(body) })));
    },
    async updateMemory(memoryId, body) {
      return OwnerMemory.parse(
        await unwrap(client.PATCH("/memories/{id}", { ...id(memoryId), body: json(body) })),
      );
    },
    async deleteMemory(memoryId) {
      await unwrap(client.DELETE("/memories/{id}", id(memoryId)));
    },
    async pushKey() {
      return PushKey.parse(await unwrap(client.GET("/push/key")));
    },
    async pushDevices() {
      return PushDeviceList.parse(await unwrap(client.GET("/push/devices")));
    },
    async addPushDevice(body) {
      return PushDevice.parse(await unwrap(client.POST("/push/devices", { body: json(body) })));
    },
    async removePushDevice(deviceId) {
      await unwrap(client.DELETE("/push/devices/{id}", id(deviceId)));
    },
    async testPushDevice(deviceId) {
      return PushTest.parse(await unwrap(client.POST("/push/devices/{id}/test", id(deviceId))));
    },
    async connectors() {
      return ConnectorList.parse(await unwrap(client.GET("/connectors")));
    },
    async sources() {
      return SourceList.parse(await unwrap(client.GET("/sources")));
    },
    async subscribe(kind, settings) {
      return Source.parse(await unwrap(client.POST("/sources", { body: { kind, settings } })));
    },
    async checkLinks(urls) {
      return LinkChecks.parse(await unwrap(client.POST("/links/check", { body: { urls } })));
    },
    async discoverSources(kind, settings) {
      return SourceDiscovery.parse(
        await unwrap(client.POST("/sources/discover", { body: { kind, settings } })),
      );
    },
    async makeSource(kind, settings) {
      return SourceDiscovery.parse(
        await unwrap(client.POST("/sources/make", { body: { kind, settings } })),
      );
    },
    async unsubscribe(sourceId) {
      await unwrap(client.DELETE("/sources/{id}", id(sourceId)));
    },
    async checkSource(sourceId) {
      await unwrap(client.POST("/sources/{id}/check", id(sourceId)));
    },
    async entries(query = {}) {
      const params = Object.fromEntries(
        Object.entries(query).filter(([, value]) => value !== undefined && value !== ""),
      );
      return EntryList.parse(await unwrap(client.GET("/entries", { params: { query: params } })));
    },
    async saveEntry(entryId) {
      return EntrySaved.parse(await unwrap(client.POST("/entries/{id}/save", id(entryId))));
    },
    async entry(entryId) {
      return Entry.parse(await unwrap(client.GET("/entries/{id}", id(entryId))));
    },
    async entryContent(entryId, origin = "auto") {
      return EntryContent.parse(
        await unwrap(
          client.GET("/entries/{id}/content", {
            params: { path: { id: entryId }, query: { origin } },
          }),
        ),
      );
    },
    async markEntryRead(entryId, read) {
      return Entry.parse(
        await unwrap(client.POST("/entries/{id}/read", { ...id(entryId), body: { read } })),
      );
    },
    async markAllRead(body) {
      return MarkedRead.parse(await unwrap(client.POST("/entries/read", { body: json(body) })));
    },
    async updateSource(sourceId, update) {
      return Source.parse(
        await unwrap(client.PATCH("/sources/{id}", { ...id(sourceId), body: json(update) })),
      );
    },
    async importSources(kind, file) {
      return SourceImport.parse(
        await unwrap(
          client.POST("/sources/import", {
            params: { query: { kind } },
            body: (await file.text()) as never,
            bodySerializer: (body) => body,
            headers: { "Content-Type": "text/x-opml" },
          }),
        ),
      );
    },
    async exportSources(kind) {
      const call = client.GET("/sources/export", {
        params: { query: { kind } },
        parseAs: "blob",
      });
      const { response } = await call;
      const blob = (await unwrap(call)) as unknown as Blob;
      const named = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "");
      return { blob, filename: named?.[1] ?? `${kind}-subscriptions` };
    },
    async activity(before, only = {}) {
      const query: {
        before?: string;
        about?: NonNullable<ActivityQuery["about"]>;
        role?: NonNullable<ActivityQuery["role"]>;
      } = {};
      if (before) query.before = before;
      if (only.about) query.about = only.about;
      if (only.role) query.role = only.role;
      return ActivityList.parse(await unwrap(client.GET("/activity", { params: { query } })));
    },
    async undo(activityId) {
      return Activity.parse(await unwrap(client.POST("/activity/{id}/undo", id(activityId))));
    },
    async bulletin(options = {}) {
      const query: { history?: "true"; before?: string } = {};
      if (options.history) query.history = "true";
      if (options.before) query.before = options.before;
      return CardList.parse(await unwrap(client.GET("/bulletin", { params: { query } })));
    },
    async markCardsSeen(ids) {
      return CardsMarkedSeen.parse(await unwrap(client.POST("/cards/seen", { body: { ids } })));
    },
    async actOnCard(cardId, action) {
      return CardActed.parse(
        await unwrap(client.POST("/cards/{id}/act", { ...id(cardId), body: { action } })),
      );
    },
    async dismissCard(cardId) {
      return Card.parse(await unwrap(client.POST("/cards/{id}/dismiss", id(cardId))));
    },
    async chat() {
      return ChatHistory.parse(await unwrap(client.GET("/chat")));
    },
    async sendChat(body, cardId) {
      return ChatSent.parse(
        await unwrap(client.POST("/chat", { body: cardId ? { body, cardId } : { body } })),
      );
    },
    async followAnswer(messageId, onMessage, signal) {
      let latest: ChatMessage | null = null;
      try {
        const stream = (await unwrap(
          client.GET("/chat/{id}/stream", {
            ...id(messageId),
            parseAs: "stream",
            ...(signal ? { signal } : {}),
          }),
        )) as ReadableStream<Uint8Array> | null;
        if (stream) {
          for await (const data of serverSentEvents(stream, signal)) {
            if (data === "{}") continue;
            latest = ChatMessage.parse(JSON.parse(data));
            onMessage(latest);
          }
        }
      } catch {
        // The stream is a convenience: the answer is stored, so read it from the conversation.
      }
      // Left (the page closed): nothing more is read or shown.
      if (signal?.aborted) throw new DOMException("the answer is no longer followed", "AbortError");
      if (latest && (latest.status === "done" || latest.status === "failed")) return latest;
      const history = ChatHistory.parse(await unwrap(client.GET("/chat")));
      const stored = history.messages.find((m) => m.id === messageId);
      if (!stored) throw new ApiError(404, "the answer is gone");
      onMessage(stored);
      return stored;
    },
    async saveAnswer(messageId) {
      return ChatSaved.parse(await unwrap(client.POST("/chat/{id}/page", id(messageId))));
    },
    async pitches() {
      return PitchList.parse(await unwrap(client.GET("/pitches")));
    },
    async dismissPitch(pitchId) {
      return Pitch.parse(await unwrap(client.POST("/pitches/{id}/dismiss", id(pitchId))));
    },
    async requestDraft(pitchId) {
      return Draft.parse(await unwrap(client.POST("/pitches/{id}/draft", id(pitchId))));
    },
    async drafts() {
      return DraftList.parse(await unwrap(client.GET("/drafts")));
    },
    async draft(draftId) {
      return Draft.parse(await unwrap(client.GET("/drafts/{id}", id(draftId))));
    },
    async createDraft(draft) {
      return Draft.parse(await unwrap(client.POST("/drafts", { body: json(draft) })));
    },
    async updateDraft(draftId, update) {
      return Draft.parse(
        await unwrap(client.PATCH("/drafts/{id}", { ...id(draftId), body: json(update) })),
      );
    },
    async deleteDraft(draftId) {
      await unwrap(client.DELETE("/drafts/{id}", id(draftId)));
    },
    async publishDraft(draftId, url) {
      return Draft.parse(
        await unwrap(
          url === null
            ? client.DELETE("/drafts/{id}/publish", id(draftId))
            : client.POST("/drafts/{id}/publish", { ...id(draftId), body: { url } }),
        ),
      );
    },
    async aiSettings() {
      return AiSettings.parse(await unwrap(client.GET("/admin/ai")));
    },
    async setAiSetting(workload, setting) {
      return AiSettings.parse(
        await unwrap(
          client.PUT("/admin/ai/{workload}", {
            params: { path: { workload } },
            body: json(setting),
          }),
        ),
      );
    },
    async resetAiSetting(workload) {
      return AiSettings.parse(
        await unwrap(client.DELETE("/admin/ai/{workload}", { params: { path: { workload } } })),
      );
    },
    async restartReembed() {
      return AiSettings.parse(await unwrap(client.POST("/admin/ai/reembed")));
    },
    async tryWebSearch(query) {
      return WebSearchTrial.parse(
        await unwrap(client.POST("/admin/ai/websearch/try", { body: { query } })),
      );
    },
    async invites() {
      return InviteList.parse(await unwrap(client.GET("/admin/invites")));
    },
    async createInvite(body) {
      return CreatedInvite.parse(await unwrap(client.POST("/admin/invites", { body: json(body) })));
    },
    async revokeInvite(inviteId) {
      return Invite.parse(await unwrap(client.DELETE("/admin/invites/{id}", id(inviteId))));
    },
    async jobs() {
      return JobList.parse(await unwrap(client.GET("/admin/jobs")));
    },
    async runJob(job) {
      return JobRun.parse(
        await unwrap(client.POST("/admin/jobs/{job}/run", { params: { path: { job } } })),
      );
    },
    async membership() {
      return Membership.parse(await unwrap(client.GET("/membership")));
    },
    async membershipCard() {
      return MembershipCard.parse(await unwrap(client.GET("/membership/card")));
    },
    async updateMembership(update) {
      return Membership.parse(await unwrap(client.PATCH("/membership", { body: json(update) })));
    },
    async leave(name) {
      return Leaving.parse(await unwrap(client.POST("/membership/leave", { body: { name } })));
    },
    async accountEmail() {
      return AccountEmail.parse(await unwrap(client.GET("/membership/email")));
    },
    async changeEmail(email) {
      return AccountEmail.parse(
        await unwrap(client.POST("/membership/email", { body: { email } })),
      );
    },
    async confirmEmail(token) {
      return EmailConfirmed.parse(
        await unwrap(client.POST("/auth/email/confirm", { body: { token } })),
      );
    },
    async signInWays() {
      return SignInWays.parse(await unwrap(client.GET("/membership/ways")));
    },
    async addPasskey() {
      const { challengeId, options } = await unwrap(client.POST("/membership/passkeys/options"));
      const response = await webauthn.startRegistration({
        optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
      });
      return SignInWays.parse(
        await unwrap(
          client.POST("/membership/passkeys/verify", {
            body: { challengeId, response: response as unknown as Record<string, unknown> },
          }),
        ),
      );
    },
    async removePasskey(passkeyId) {
      return SignInWays.parse(
        await unwrap(client.DELETE("/membership/passkeys/{id}", id(passkeyId))),
      );
    },
    async removeGoogle() {
      return SignInWays.parse(await unwrap(client.DELETE("/membership/google")));
    },
    async extensionConnections() {
      return ExtensionConnections.parse(await unwrap(client.GET("/membership/extensions")));
    },
    async disconnectExtension(connectionId) {
      return ExtensionConnections.parse(
        await unwrap(client.DELETE("/membership/extensions/{id}", id(connectionId))),
      );
    },
    async myInvites() {
      return MyInvites.parse(await unwrap(client.GET("/invites")));
    },
    async sendInvite(email) {
      return MyInvites.parse(await unwrap(client.POST("/invites", { body: { email } })));
    },
    async withdrawInvite(inviteId) {
      return MyInvites.parse(await unwrap(client.DELETE("/invites/{id}", id(inviteId))));
    },
    async interests() {
      return InterestProfile.parse(await unwrap(client.GET("/interests")));
    },
    async correctInterest(kind, key, correction) {
      return Interest.parse(
        await unwrap(client.PUT("/interests", { body: { kind, key, correction } })),
      );
    },
    async inviteLink(token) {
      return InviteLink.parse(
        await unwrap(client.POST("/auth/register/link", { body: { token } })),
      );
    },
    async recover(email) {
      await unwrap(client.POST("/auth/recover", { body: { email } }));
    },
    async signInOffer() {
      return SignInOffer.parse(await unwrap(client.GET("/auth/ways")));
    },
    async googleStart(start) {
      const started = await unwrap(client.POST("/auth/google/start", { body: json(start) }));
      return GoogleStarted.parse(started).url;
    },
    async register(token, name) {
      const { challengeId, options } = await unwrap(
        client.POST("/auth/register/options", { body: { token, ...(name ? { name } : {}) } }),
      );
      const response = await webauthn.startRegistration({
        optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
      });
      return Me.parse(
        await unwrap(
          client.POST("/auth/register/verify", {
            body: {
              challengeId,
              response: response as unknown as Record<string, unknown>,
              ...(name ? { name } : {}),
            },
          }),
        ),
      );
    },
    async signIn({ verifyUser = false, keepAccount = false } = {}) {
      const params = {
        query: {
          ...(verifyUser ? { verify: "user" as const } : {}),
          ...(keepAccount ? { keep: "account" as const } : {}),
        },
      };
      const { challengeId, options } = await unwrap(
        client.POST("/auth/sign-in/options", { params }),
      );
      const response = await webauthn.startAuthentication({
        optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON,
      });
      return Me.parse(
        await unwrap(
          client.POST("/auth/sign-in/verify", {
            params,
            body: { challengeId, response: response as unknown as Record<string, unknown> },
          }),
        ),
      );
    },
    async signOut() {
      await unwrap(client.POST("/auth/sign-out"));
    },
  };
}

/** The `data` of each server-sent event in a stream. */
export async function* serverSentEvents(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = stream.getReader();
  // Aborting, or leaving the loop early, cancels the stream so its connection closes (#275).
  const stop = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", stop, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      if (signal?.aborted) return;
      const { value, done } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = event
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) yield data;
        end = buffer.indexOf("\n\n");
      }
      if (done) return;
    }
  } finally {
    signal?.removeEventListener("abort", stop);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
