import { botWall } from "@library/extractor/server";
import {
  type AcquisitionAccepted,
  type AcquisitionList,
  AcquisitionState,
  ActivityQuery,
  AddToCollection,
  AnnouncementSeen,
  type AnnouncementState,
  AppFaults,
  AskDataRequest,
  CardAct,
  CardQuery,
  type CardsMarkedSeen,
  CardsSeen,
  CHANGE_AGE,
  CHAT_MOST,
  type ChatSaved,
  ChatSend,
  type ChatSent,
  CheckSources,
  ClientError,
  type CollectionDetail,
  type CollectionList,
  CollectionUpdate,
  CommentReply,
  type ConnectorList,
  CreateCapture,
  CreateCollection,
  CreateComment,
  CreateDraft,
  CreateHighlight,
  CreateNote,
  captureOrigin,
  type DataRequestList,
  type DownloadRefusal,
  type DraftList,
  DraftUpdate,
  type EmptiedDeleted,
  EmptyDeleted,
  type EncyclopediaIndex,
  EntriesRead,
  EntryContentQuery,
  EntryQuery,
  type EntrySaved,
  ExportQuery,
  FolderUpdate,
  type FolderUpdated,
  type Health,
  type HighlightCreated,
  InterestCorrection,
  type InterestProfile,
  type Item,
  ItemCollections,
  type ItemHighlights,
  type ItemList,
  ItemQuery,
  ItemUpdate,
  LeaveRequest,
  LinkCheckRequest,
  type LinkChecks,
  type LinkList,
  LinkUpdate,
  MAX_PDF_BYTES,
  MAX_TEXT_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  type MarkedRead,
  MarkRead,
  Me,
  MembershipUpdate,
  NewOwnerMemory,
  OwnerMemoryUpdate,
  type Page,
  type PageKindList,
  PageListQuery,
  type PageVersion,
  type PitchList,
  PlaceUpdate,
  ProgressUpdate,
  PublishDraft,
  ReportProblem,
  RequestBlockTranscript,
  SaveRequest,
  type SaveResponse,
  SearchQuery,
  type ShelfCounts,
  ShelfMove,
  type SourceDiscovery,
  type SourceImport,
  type SourceList,
  SourceListQuery,
  type SourcesChecked,
  SourceUpdate,
  Subscribe,
  type SyncPage,
  type TopicList,
  UNDO_REFUSED,
  UpdateNote,
  type UpNext,
} from "@library/schema";
import { faultPlace, RETIRED_PATHS } from "@library/schema/contract";
import { cleanLogs, logEvent } from "@library/schema/logs";
import { openApiDocument } from "@library/schema/openapi";
import { connectorList } from "@library/sources";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { accountEmail, askEmailChange } from "./account-email";
import { acceptAcquisition, saveEntry } from "./acquire";
import { highlightQuote, retryIfFailed, startProcessing } from "./actions";
import { Activities } from "./activity";
import { adminSignIn } from "./admin-service";
import { keepDeadLetters, sendOrKeep } from "./again";
import { expireAnswers } from "./agent/answering";
import { AgentBudgetRefused, agentRuntime, DraftNotWritten } from "./agent/runtime";
import { modelsFor } from "./ai";
import { announcementFor, putAway } from "./announcements";
import { appSession, appSignIn, endAppSession } from "./app-sign-in";
import { servedVersion, versionsInUse } from "./app-versions";
import { assistantConnections, disconnectAssistant } from "./assistant-connections";
import { assistantSignIn } from "./assistant-service";
import {
  type AppEnv,
  allowedOrigins,
  auth,
  bearer,
  forgetSessions,
  requireUser,
  SESSION_COOKIE,
  sameOrigin,
} from "./auth";
import { benchSignIn } from "./bench-service";
import { canHaveTranscript, mediaOf } from "./body-media";
import { cappedBytes, countBody, MAX_LIST_FILE_BYTES, refuseLargeBodies } from "./body-size";
import { blockTranscripts, queueBlockTranscript } from "./body-transcripts";
import { Acquisitions } from "./bulletin";
import { Cards } from "./cards";
import { changesSince } from "./changes";
import { Chat } from "./chat";
import { chatStream } from "./chat-stream";
import { Collections } from "./collections";
import { askDataRequest, myDataRequests } from "./data-requests";
import { Deletion } from "./deletion";
import {
  fileSnapshotKey,
  forgetFetchedFile,
  hashObject,
  hashStream,
  layoutKey,
  mapImages,
  titleFromName,
  uploadMediaType,
} from "./documents";
import { EncyclopediaActions } from "./encyclopedia/actions";
import { saveAnswerPage } from "./encyclopedia/answers";
import { askAboutComment } from "./encyclopedia/ask";
import { Comments } from "./encyclopedia/comments";
import { syncTopicPages } from "./encyclopedia/compile";
import { embedPage } from "./encyclopedia/embed";
import { deleteItem, restoreItem } from "./encyclopedia/items";
import { withdrawMark } from "./encyclopedia/lifecycle";
import { Encyclopedia } from "./encyclopedia/pages";
import { itemEnrichment } from "./enrichment";
import { entryContent } from "./entry-content";
import { exportPart, exportPlan } from "./export";
import {
  disconnectExtension,
  endExtensionSession,
  extensionConnections,
  extensionSession,
  extensionSignIn,
} from "./extension-sign-in";
import { DayFull, restingNow } from "./fair-use";
import { saysMore } from "./fuller-page";
import { Highlights } from "./highlights";
import { idempotency } from "./idempotency";
import { xHasMore } from "./integrations/x-api";
import { requestInvite } from "./invite-requests";
import { invites } from "./invites";
import { handleQueue, type JobMessage, runScheduledJobs } from "./jobs";
import { Knowledge } from "./knowledge";
import { Ledger } from "./ledger";
import { Library, uploadUrl } from "./library";
import { checkLinks, keptAs } from "./link-check";
import { makeSource } from "./made-feeds";
import { knowLanguage } from "./mail-language";
import { fileKey, forgetCopy, itemMedia, visualPassAutomatic, youtubeUrl } from "./media";
import { ASSET_PATH, assetKey, CaptureError, createCapture, describeAgain } from "./media-captures";
import { leave, tellClosed, tellWays } from "./members";
import { Members } from "./membership";
import { OwnerMemories } from "./memories";
import { canBeHeard, pageMedia } from "./page-media";
import { removePassages } from "./passages";
import { Periodicals } from "./periodicals";
import {
  handleBatch,
  incomingKey,
  type PipelineMessage,
  passSlow,
  queueBodyWork,
  queueVisualPass,
  sendTranscribe,
} from "./pipeline";
import { WritingDesk } from "./publicist";
import { push } from "./push";
import { type R2Part, servedRange } from "./ranges";
import {
  COSTLY,
  checksWithin,
  dayFull,
  limitByAddress,
  limitByMember,
  refuseSave,
  savingRefused,
  tooMany,
  withinLimit,
} from "./rate-limits";
import { stageFault } from "./reasons";
import { endItemReport, itemReport, reportItem } from "./reports";
import { resurfaceRelated, upNext } from "./review";
import { librarianRuns } from "./run-scores";
import { search, TYPING_PATIENCE } from "./search";
import { setup } from "./setup";
import {
  addPasskey,
  newPasskeyOptions,
  removeGoogle,
  removePasskey,
  signInWays,
  wayCheck,
} from "./sign-in-ways";
import { addStored, deleteStored, holdRoom, NO_ROOM } from "./storage";
import { door } from "./store/door";
import { serveLibraryWith } from "./store/member-store";
import { isClosed, LibraryMoving, MOVING, MOVING_RETRY_SECONDS } from "./store/moving";
import { madeAt, syncPage } from "./sync";
import { newId, now, sha256Hex } from "./util";
import { deleteVectors } from "./vectors";
import { webmcp } from "./webmcp";

// Before anything is written: no line of the log names a page or quotes a text (decision 1271).
cleanLogs();

const app = new Hono<AppEnv>();

/**
 * A save past the member's saves for the day is refused where its item would be made (`DayFull`
 * from `Library.createItem`), so it is answered here for every route at once, and no door can
 * forget it. Anything else that is thrown is answered as Hono answers it by default.
 */
app.onError((error, c) => {
  if (error instanceof DayFull) return refuseSave(c, dayFull(error));
  // A change to a library that is being moved into its store (#560).
  if (error instanceof LibraryMoving)
    return c.json({ error: MOVING }, 503, { "Retry-After": String(MOVING_RETRY_SECONDS) });
  if (error instanceof HTTPException) return error.getResponse();
  console.error(error);
  return c.text("Internal Server Error", 500);
});

/**
 * What every answer carries (decision 1085). An answer of the API is data, never a page: nothing
 * in it may load, run or be framed, and no browser guesses its type. A route that answers with a
 * page or a file sets a policy of its own, which stays.
 */
app.use("*", async (c, next) => {
  await next();
  const set = (name: string, value: string) => {
    if (!c.res.headers.has(name)) c.res.headers.set(name, value);
  };
  set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  set("X-Content-Type-Options", "nosniff");
  set("Referrer-Policy", "no-referrer");
  set("Strict-Transport-Security", "max-age=31536000");
});

// The landing page's form for asking for an invitation (decision 810). Before the checks below,
// which let in only the web app and the extension: this route takes the landing page's origin
// and nothing else, and reads no session.
app.post("/invite-requests", requestInvite);

app.use("*", (c, next) =>
  cors({
    // The web app, and the Chrome extension: it has no host permission, so its requests are
    // ordinary cross-origin ones and need these headers (decision 507).
    origin: (origin) => (allowedOrigins(c.env).has(origin) ? origin : null),
    credentials: true,
    // The outbox waits as long as a repeat of a running change is told to (decision 485).
    exposeHeaders: ["Retry-After", "Idempotent-Replayed"],
    // How long a browser keeps the leave it asked for before a change, so that it does not ask
    // before each one. Two hours is the most Chrome keeps; another browser cuts it to its own.
    maxAge: 7200,
  })(c, next),
);
app.use("*", knowLanguage);
app.use("*", sameOrigin);
// No body is read past what its route takes (decision 1491).
app.use("*", refuseLargeBodies);
// An app on a phone that is too old for what follows is told so, before anything else is done.
app.use("*", servedVersion);

app.get("/health", (c) => {
  const body: Health = {
    status: "ok",
    commit: c.env.COMMIT,
    environment: c.env.ENVIRONMENT as Health["environment"],
  };
  return c.json(body);
});

app.route("/auth", auth);

/** The API contract as an OpenAPI document, generated from packages/schema (decision 204). */
let openApi: Record<string, unknown> | null = null;
app.get("/openapi.json", (c) => {
  openApi ??= openApiDocument();
  return c.json(openApi);
});

// The doors that hand a session on, for anybody to knock at: each looks in the database first.
for (const path of [
  "/assistant-sign-in",
  "/extension-sign-in",
  "/extension/sessions",
  "/app-sign-in",
  "/app/sessions",
  "/bench-sign-in",
  "/admin-sign-in",
])
  app.use(path, limitByAddress("DOOR_LIMIT"));

/** The sign-in hand-off for an assistant connecting through the MCP Worker (decision 183). */
app.get("/assistant-sign-in", assistantSignIn);
/** The Chrome extension's sign-in: the hand-off page, and its code for a session (decision 507). */
app.get("/extension-sign-in", extensionSignIn);
app.post("/extension/sessions", extensionSession);
app.delete("/extension/sessions", endExtensionSession);
/** The iPhone app's sign-in: the hand-off page, and its code for a session (decision 1102). */
app.get("/app-sign-in", appSignIn);
app.post("/app/sessions", appSession);
app.delete("/app/sessions", endAppSession);
/** The sign-in hand-off for the model test bench (decision 332). */
app.get("/bench-sign-in", benchSignIn);
/** The sign-in hand-off for the admin portal (decision 762). */
app.get("/admin-sign-in", adminSignIn);

/**
 * The MCP server and its OAuth server moved to their own Worker (decision 183). A connector still
 * set to this host is told where to go instead of being asked to sign in.
 */
for (const path of RETIRED_PATHS)
  app.all(path, (c) =>
    c.json(
      {
        error: "moved",
        error_description: `The Library's MCP server moved to ${c.env.MCP_ORIGIN}/mcp. Remove this connector and add that address.`,
      },
      410,
    ),
  );

const api = new Hono<AppEnv>();
api.use("*", requireUser);
api.use("*", countBody);
api.use("*", versionsInUse);
// A member whose library is in a store of their own is answered there (decision 1005).
api.use("*", door);
for (const [method, path] of COSTLY) api.on(method, path, limitByMember);
api.use("*", idempotency);

api.get("/me", async (c) => {
  const user = await c.env.DB.prepare("SELECT id, name, admin FROM users WHERE id = ?")
    .bind(c.var.userId)
    .first<{ id: string; name: string; admin: number }>();
  return c.json(Me.parse(user ? { ...user, admin: user.admin === 1 } : null));
});

api.get("/setup", (c) => c.json(setup(c.env)));

/**
 * What each link pasted into Add is (decision 851), so the dialog can offer to subscribe to a feed
 * instead of saving it, and the member's own item for a page they keep already (#881), so Add can
 * say so. Reads the links and keeps nothing.
 */
api.post("/links/check", async (c) => {
  const body = LinkCheckRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  // It reads public pages on the member's behalf: each link counts against a limit of its own.
  if (!(await checksWithin(c.env, c.var.userId, body.data.urls.length))) return tooMany(c);
  const library = new Library(c.env.DB, c.var.userId);
  const [links, kept] = await Promise.all([
    checkLinks(c.env.DB, body.data.urls),
    Promise.all(body.data.urls.map((url) => keptAs(c.env.DB, library, url))),
  ]);
  return c.json({
    links: links.map((link, i) => ({ ...link, ...(kept[i] ? { kept: kept[i] } : {}) })),
  } satisfies LinkChecks);
});

/**
 * Save. Only the work needed to answer is on the request path: the client's page (if any) goes to
 * R2, the item row to D1, and a message to the pipeline queue. Snapshot and extraction follow.
 */
api.post("/items", async (c) => {
  const body = SaveRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const refusal = await savingRefused(c.env, c.var.userId);
  if (refusal) return refuseSave(c, refusal);
  // A page sent while a bot check showed is refused before it can replace or become an item.
  const wall = body.data.html !== undefined ? botWall(body.data.html) : null;
  if (wall)
    return c.json(
      {
        error: `The page was a bot check (${wall}), not the page. Pass the check in the browser, then save again.`,
      },
      422,
    );
  const library = new Library(c.env.DB, c.var.userId);
  // One page is one item (decisions 466, 706 and 752). The page as the owner's browser shows it
  // replaces the server's capture of the same page (a paywall, a bot wall), a failed item is
  // tried again, and any other item the owner already keeps is answered as it is.
  const html = body.data.html;
  const known = await library.savedPage(body.data.url, html !== undefined);
  // A link to an X post that X may have more of than what is kept is read again when it is saved
  // again, into the same item (decisions 670, 1900 and 1908).
  if (
    known?.action === "same" &&
    html === undefined &&
    known.fetched &&
    (await xHasMore(c.env.DB, c.var.userId, known.item.id, body.data.url))
  )
    known.action = "recapture";
  // A page the member's browser sent before, which showed less of it then: before a sign-in, or as
  // the phone read it by itself (decision 1972).
  if (known?.action === "same" && html !== undefined && known.item.status === "ready")
    if (await saysMore(c.env, library, known.item.id, html)) known.action = "recapture";
  if (known?.action === "same")
    return c.json(
      {
        id: known.item.id,
        type: known.item.type,
        status: known.item.status,
        shelf: known.item.shelf,
        keptBefore: true,
      } satisfies SaveResponse,
      202,
    );
  const found = known?.action === "recapture" ? known.item : null;
  if (found && (await library.restartCapture(found.id))) {
    try {
      await forgetFetchedFile(c.env, library.userId, found);
      // Without a page from the browser, the snapshot stage fetches it.
      if (html !== undefined)
        await c.env.SNAPSHOTS.put(incomingKey(library.userId, found.id), html, {
          httpMetadata: { contentType: "text/html; charset=utf-8" },
        });
      await c.env.INGEST.send({
        stage: "snapshot",
        userId: library.userId,
        itemId: found.id,
      } satisfies PipelineMessage);
    } catch (error) {
      // The item keeps what it had: a page that could not be taken leaves it as it was.
      await library.abandonRestart(found);
      return c.json(
        { error: `could not start processing: ${(error as Error).message}`, id: found.id },
        503,
      );
    }
    return c.json(
      {
        id: found.id,
        type: found.type,
        status: "queued",
        shelf: found.shelf,
        keptBefore: true,
      } satisfies SaveResponse,
      202,
    );
  }
  // Another save took the failed item a moment ago: it is that item, not a new one.
  if (found)
    return c.json(
      {
        id: found.id,
        type: found.type,
        status: "queued",
        shelf: found.shelf,
        keptBefore: true,
      } satisfies SaveResponse,
      202,
    );
  const item = await library.createItem(body.data.url);
  const failed = await startProcessing(c.env, library, item.id, html);
  if (failed) return c.json({ error: failed, id: item.id }, 503);
  return c.json(
    { id: item.id, type: item.type, status: item.status, shelf: item.shelf } satisfies SaveResponse,
    202,
  );
});

/**
 * Uploads a PDF, an EPUB or a text (docs/product-spec.md, "Uploads"). The body is the file itself, with its
 * media type, and `name` its file name. Like a save, the request only stores the file and queues
 * the pipeline; extraction follows. A file the library has already is answered with its item
 * (decision 1885), so it is stored and its hash taken before an item is made.
 */
api.post("/uploads", async (c) => {
  const name = (c.req.query("name") ?? "").trim().slice(0, 300);
  if (!name) return c.json({ error: "the file's name is missing" }, 400);
  const contentType = uploadMediaType(c.req.header("content-type"), name);
  if (!contentType)
    return c.json({ error: "Only PDF, EPUB, Markdown and text files can be added." }, 415);
  const length = Number(c.req.header("content-length") ?? Number.NaN);
  if (!Number.isFinite(length) || length <= 0)
    return c.json({ error: "the upload needs a Content-Length" }, 411);
  const text = contentType.startsWith("text/");
  const most = text
    ? MAX_TEXT_UPLOAD_BYTES
    : contentType === "application/pdf"
      ? MAX_PDF_BYTES
      : MAX_UPLOAD_BYTES;
  if (length > most)
    return c.json(
      { error: `The file is larger than the Library takes, which is ${most / 1024 / 1024} MB.` },
      413,
    );
  const body = c.req.raw.body;
  if (!body) return c.json({ error: "the file is empty" }, 400);
  const refusal = await savingRefused(c.env, c.var.userId);
  if (refusal) return refuseSave(c, refusal);
  const library = new Library(c.env.DB, c.var.userId);
  const keptAnswer = async (same: Item) => {
    await retryIfFailed(c.env, library, { action: "same", item: same });
    const kept = (await library.getItem(same.id)) ?? same;
    return c.json(
      {
        id: kept.id,
        type: kept.type,
        status: kept.status,
        shelf: kept.shelf,
        keptBefore: true,
      } satisfies SaveResponse,
      202,
    );
  };
  // A file needs room (decision 870): held before the item is made, so a library that is full
  // gains no item that failed. What was held for a file that was not kept is given back. One the
  // library has already needs none: it is only read through, to be known.
  if (!(await holdRoom(c.env.DB, c.var.userId, length))) {
    const same = await library.itemOfFile(await hashStream(body));
    return same ? keptAnswer(same) : c.json({ error: NO_ROOM }, 403);
  }
  const id = newId();
  const key = fileSnapshotKey(library.userId, id);
  const giveBack = async () => {
    await c.env.SNAPSHOTS.delete(key).catch(() => {});
    await addStored(c.env.DB, c.var.userId, -length).catch(() => {});
  };
  let hash: string;
  try {
    await c.env.SNAPSHOTS.put(key, body, {
      httpMetadata: { contentType },
      customMetadata: { name },
    });
    hash = await hashObject(c.env.SNAPSHOTS, key);
  } catch (error) {
    await giveBack();
    stageFault("snapshot");
    return c.json({ error: `could not store the upload: ${(error as Error).message}` }, 503);
  }
  const same = await library.itemOfFile(hash);
  if (same) {
    await giveBack();
    return keptAnswer(same);
  }
  const type = text ? "article" : contentType === "application/pdf" ? "pdf" : "epub";
  const item = await library
    .createItem(uploadUrl(name), {
      id,
      type,
      title: titleFromName(name, false),
      // With the item, so the same file sent again is known before the queue came to this one.
      extra: () =>
        library.snapshotRow(id, {
          key,
          captureMethod: "client",
          origin: captureOrigin({ url: uploadUrl(name), by: "client" }),
          contentHash: hash,
          contentType,
          size: length,
        }),
    })
    .catch(async (error) => {
      await giveBack();
      throw error;
    });
  try {
    await c.env.INGEST.send({
      stage: "snapshot",
      userId: library.userId,
      itemId: item.id,
    } satisfies PipelineMessage);
  } catch (error) {
    const reason = `could not store the upload: ${(error as Error).message}`;
    stageFault("snapshot");
    await library.recordFailure(item.id, "snapshot", reason);
    return c.json({ error: reason, id: item.id }, 503);
  }
  return c.json(
    { id: item.id, type: item.type, status: item.status, shelf: item.shelf } satisfies SaveResponse,
    202,
  );
});

/**
 * The Library, newest save first unless `order=oldest`: one shelf (`shelf`), every shelf with Read included (the All
 * view, without `shelf`), or Deleted (`view=deleted`).
 */
api.get("/items", async (c) => {
  const query = ItemQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid request", issues: query.error.issues }, 400);
  const { limit = 100, before, shelf, type, collection, order, view } = query.data;
  try {
    if (view === "deleted")
      return c.json(
        (await new Deletion(c.env.DB, c.var.userId).listDeleted(limit, before)) satisfies ItemList,
      );
    const list = await new Library(c.env.DB, c.var.userId).listItems(limit, before, {
      shelf,
      type,
      collection,
      order,
    });
    return c.json(list);
  } catch (error) {
    if (error instanceof RangeError) return c.json({ error: error.message }, 400);
    throw error;
  }
});

/** How many items each Library view holds. */
api.get("/shelves", async (c) =>
  c.json((await new Library(c.env.DB, c.var.userId).shelfCounts()) satisfies ShelfCounts),
);

/** Up next: the five highest-ranked Reading items with a reason each, ranked now (decision 208). */
api.get("/up-next", async (c) =>
  c.json({ entries: await upNext(c.env.DB, c.var.userId) } satisfies UpNext),
);

/**
 * The owner moves an item to a shelf: Read, Archive, Keep as reference, or Back to
 * Reading. Moving it back undoes the move. After Mark as read, the Librarian may bring related archived
 * items back to Up next.
 */
api.put("/items/:id/shelf", async (c) => {
  const body = ShelfMove.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const library = new Library(c.env.DB, c.var.userId);
  const before = await library.getItem(c.req.param("id"));
  const item = await library.moveToShelf(
    c.req.param("id"),
    body.data.shelf,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  if (!before || !item) return c.json({ error: "not found" }, 404);
  if (before.shelf !== "done" && item.shelf === "done")
    c.executionCtx.waitUntil(
      resurfaceRelated(c.env.DB, c.var.userId, item.id, "finished").catch(() => []),
    );
  // A video put on Reading gets its visual pass, as videos saved to Reading do (decision 16).
  if (
    item.shelf === "reading" &&
    visualPassAutomatic(item) &&
    (item.enrichment === "done" || (item.enrichment === "skipped" && !item.doNotProcess))
  )
    await queueVisualPass(c.env, library, item.id, false).catch(() => {});
  // What plays in its body gets its transcripts too, and its figures their descriptions, once
  // extraction is past.
  if (item.shelf === "reading" && before.shelf !== "reading" && item.status === "ready")
    c.executionCtx.waitUntil(
      queueBodyWork(c.env, library, item.id).catch((error) =>
        console.error("the work on a body could not be queued", error),
      ),
    );
  return c.json(item);
});

api.get("/items/:id", async (c) => {
  const item = await new Library(c.env.DB, c.var.userId).getItem(c.req.param("id"));
  return item ? c.json(item) : c.json({ error: "not found" }, 404);
});

/**
 * Deletes an item (decision 197). Without `permanently`, the item moves to Deleted with its
 * highlights, notes and links, and can be restored. `?permanently=true` deletes an item already in
 * Deleted for good, its stored files and search entries included. What could not all go at once is
 * finished by the schedule, and answered the same: it cannot come back (decision 1516).
 */
api.delete("/items/:id", async (c) => {
  const deletion = new Deletion(c.env.DB, c.var.userId);
  if (c.req.query("permanently") === "true") {
    const result = await deletion.purge(c.env, c.req.param("id"));
    if (result === "missing") return c.json({ error: "not found" }, 404);
    if (result === "not deleted")
      return c.json({ error: "only an item in Deleted can be deleted permanently" }, 409);
    return c.body(null, 204);
  }
  const item = await deleteItem(c.env.DB, c.var.userId, c.req.param("id"));
  return item ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/** Brings an item back from Deleted. */
api.post("/items/:id/restore", async (c) => {
  const result = await restoreItem(c.env.DB, c.var.userId, c.req.param("id"));
  if (result === "missing") return c.json({ error: "not found" }, 404);
  if (result === "not deleted") return c.json({ error: "the item is not in Deleted" }, 409);
  return c.json(result);
});

/**
 * Empty Deleted (#875): everything deleted up to the time the member was shown goes for good, as
 * many in one request as it has time for. The page asks again until none is left; a request that
 * is never followed by another loses nothing, and the rest waits in Deleted.
 */
api.post("/deleted/empty", async (c) => {
  const body = EmptyDeleted.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const left = await new Deletion(c.env.DB, c.var.userId).empty(c.env, body.data.upTo);
  return c.json({ left } satisfies EmptiedDeleted);
});

/** Whether the item is shared with the admin (Report a problem, decision 763). */
api.get("/items/:id/report", async (c) => {
  const state = await itemReport(c.env.DB, c.var.userId, c.req.param("id"));
  return state === "missing" ? c.json({ error: "not found" }, 404) : c.json(state);
});

/**
 * Reports a problem with the item: shares its address and saved copy with the admin for thirty
 * days, and says so in the activity log. The one way anything of a library reaches the admin.
 */
api.post("/items/:id/report", async (c) => {
  const body = ReportProblem.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const report = await reportItem(c.env.DB, c.var.userId, c.req.param("id"), body.data.note);
  return report === "missing"
    ? c.json({ error: "not found" }, 404)
    : c.json({ report, answered: null });
});

/** Stops sharing the item with the admin. */
api.delete("/items/:id/report", async (c) => {
  const ended = await endItemReport(c.env.DB, c.var.userId, c.req.param("id"));
  return ended === "missing"
    ? c.json({ error: "not found" }, 404)
    : c.json({ report: null, answered: null });
});

api.get("/items/:id/content", async (c) => {
  const content = await new Library(c.env.DB, c.var.userId).getContent(c.req.param("id"));
  if (!content) return c.json({ error: "not found" }, 404);
  // Images kept from the item's file are served by this API: their addresses are made absolute.
  const origin = new URL(c.req.url).origin;
  return c.json({
    ...content,
    blocks: mapImages(content.blocks, (src) => (ASSET_PATH.test(src) ? origin + src : src)),
  });
});

/**
 * An item's stored file: an uploaded or fetched PDF, EPUB, audio or video file, or the media a
 * saved page plays. Supports range requests, so players can seek.
 */
api.get("/items/:id/file", async (c) => {
  const library = new Library(c.env.DB, c.var.userId);
  if (!(await library.getItem(c.req.param("id")))) return c.json({ error: "not found" }, 404);
  const key = await fileKey(c.env.SNAPSHOTS, library, c.req.param("id"));
  if (!key) return c.json({ error: "the item has no file" }, 404);
  const onlyIf = unlessKept(c.req.raw);
  let range = c.req.header("range");
  let object = await c.env.SNAPSHOTS.get(key, {
    onlyIf,
    ...(range ? { range: c.req.raw.headers } : {}),
  });
  // A part is asked for to go with parts of the file as it was: of another file, all is sent.
  const goesWith = c.req.header("if-range");
  if (object && range && goesWith && goesWith !== object.httpEtag) {
    if ("body" in object) await object.body.cancel();
    range = undefined;
    object = await c.env.SNAPSHOTS.get(key, { onlyIf });
  }
  if (!object) return c.json({ error: "not found" }, 404);
  if (!("body" in object)) return stillKept(object, FILE_KEPT);
  const headers = new Headers({
    ...fileTypeHeaders(object.httpMetadata?.contentType),
    "Accept-Ranges": "bytes",
    "Cache-Control": FILE_KEPT,
    ETag: object.httpEtag,
  });
  const served =
    range && "range" in object ? servedRange(object.size, object.range as R2Part) : null;
  if (served) {
    const { offset, length } = served;
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("Content-Length", String(length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { headers });
});

/** Where a PDF's text is drawn on its pages, for the page view's text layer. */
api.get("/items/:id/layout", async (c) => {
  if (!(await new Library(c.env.DB, c.var.userId).getItem(c.req.param("id"))))
    return c.json({ error: "not found" }, 404);
  // As it was written: it was checked then, and a long PDF's is tens of megabytes (#1116).
  const object = await c.env.SNAPSHOTS.get(layoutKey(c.var.userId, c.req.param("id")), {
    onlyIf: c.req.raw.headers,
  });
  if (!object) return c.json({ error: "the item has no page layout" }, 404);
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "private, no-cache",
    ETag: object.httpEtag,
  });
  if (!("body" in object)) return new Response(null, { status: 304, headers });
  return new Response(object.body, { headers });
});

/**
 * The player, transcript state and visual pass of a video or audio item, and how the transcripts
 * of what plays in any item's body stand.
 */
api.get("/items/:id/media", async (c) => {
  const library = new Library(c.env.DB, c.var.userId);
  const item = await library.getItem(c.req.param("id"));
  if (!item) return c.json({ error: "not found" }, 404);
  const fileUrl = new URL(`/items/${item.id}/file`, c.req.url).href;
  const body = await blockTranscripts(c.env.DB, library, item);
  return c.json(await itemMedia(c.env.DB, library, item, fileUrl, body, c.env.SNAPSHOTS));
});

/**
 * Makes the transcript of one video or recording in an item's body, on the member's request
 * (decision 1050). It costs a fetch and a model call, so it counts in the minute's limit.
 */
api.post("/items/:id/media/transcript", async (c) => {
  const body = RequestBlockTranscript.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const library = new Library(c.env.DB, c.var.userId);
  const item = await library.getItem(c.req.param("id"));
  if (!item) return c.json({ error: "not found" }, 404);
  const content = await library.getContent(item.id);
  const block = mediaOf(content?.blocks ?? []).find((media) => media.src === body.data.src);
  if (!block) return c.json({ error: "not found" }, 404);
  if (block.transcript) return c.body(null, 202);
  if (item.status !== "ready") return c.json({ error: "the item is still being processed" }, 409);
  if (!canHaveTranscript(block, item.doNotProcess))
    return c.json({ error: "no transcript of this can be made" }, 409);
  const refusal = await savingRefused(c.env, c.var.userId);
  if (refusal) return refuseSave(c, refusal);
  await queueBlockTranscript(c.env, library, item.id, block.src, true);
  return c.body(null, 202);
});

/** Makes (or makes again) the transcript of a video or audio item, then enrichment. */
api.post("/items/:id/transcript", async (c) => {
  const library = new Library(c.env.DB, c.var.userId);
  const item = await library.getItem(c.req.param("id"));
  if (!item) return c.json({ error: "not found" }, 404);
  if (item.type !== "video" && item.type !== "audio")
    return c.json({ error: "only video and audio items have a transcript" }, 409);
  if (item.status !== "ready") return c.json({ error: "the item is still being processed" }, 409);
  const status = await library.jobStatus(item.id, "transcribe");
  if (status === "queued" || status === "running") return c.body(null, 202);
  const snapshot = await library.getSnapshot(item.id);
  const heard =
    snapshot &&
    canBeHeard(
      item,
      snapshot,
      await pageMedia(c.env.SNAPSHOTS, c.var.userId, item, snapshot),
      (await library.getContent(item.id))?.blocks,
    );
  if (!heard) return c.json({ error: "no transcript of this can be made" }, 409);
  // A copy no transcript came of may be the reason: the recording is fetched again. Of two who ask
  // at once one takes the job first, so a run the other started never loses the copy it made.
  if (status === "failed") {
    if (!(await library.takeFailed(item.id, "transcribe"))) return c.body(null, 202);
    await forgetCopy(c.env, c.var.userId, item.id);
  }
  if (item.enrichment !== "pending" && !item.doNotProcess)
    await c.env.DB.batch(library.itemUpdate(item.id, { enrichment: "pending" }, Date.now()));
  await sendTranscribe(c.env, library, item.id);
  return c.body(null, 202);
});

/** Runs the visual pass over a video on the owner's request (decision 16). */
api.post("/items/:id/visual-pass", async (c) => {
  const library = new Library(c.env.DB, c.var.userId);
  const item = await library.getItem(c.req.param("id"));
  if (!item) return c.json({ error: "not found" }, 404);
  if (item.type !== "video" || !youtubeUrl(item))
    return c.json({ error: "the visual pass is available for YouTube videos" }, 409);
  if (item.doNotProcess) return c.json({ error: "the item is marked do not process" }, 409);
  await queueVisualPass(c.env, library, item.id, true);
  return c.body(null, 202);
});

/** Saves the reading position (and progress) of an item. */
api.put("/items/:id/progress", async (c) => {
  const body = ProgressUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const item = await new Library(c.env.DB, c.var.userId).saveProgress(
    c.req.param("id"),
    body.data,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  return item ? c.json(item) : c.json({ error: "not found" }, 404);
});

/** Saves where the member is in a long video or recording of the item's body (decision 1055). */
api.put("/items/:id/media/place", async (c) => {
  const body = PlaceUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const saved = await new Library(c.env.DB, c.var.userId).savePlace(
    c.req.param("id"),
    body.data,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  if (saved === "absent") return c.json({ error: "not found" }, 404);
  if (saved === "short")
    return c.json({ error: "only what is ten minutes or longer keeps its place" }, 409);
  return c.json(saved);
});

/**
 * Records that the owner opened an item in the reader (a behaviour event and a touch). An archived
 * item the Librarian resurfaced returns to Reading; the answer is the item as it is now.
 */
api.post("/items/:id/opened", async (c) => {
  const item = await new Library(c.env.DB, c.var.userId).recordOpened(
    c.req.param("id"),
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  return item ? c.json(item) : c.json({ error: "not found" }, 404);
});

/** All of an item's highlights and notes, together. */
api.get("/items/:id/highlights", async (c) => {
  const id = c.req.param("id");
  if (!(await new Library(c.env.DB, c.var.userId).getItem(id)))
    return c.json({ error: "not found" }, 404);
  const highlights = new Highlights(c.env.DB, c.var.userId);
  const body: ItemHighlights = {
    highlights: await highlights.list(id),
    notes: await highlights.notes(id),
  };
  return c.json(body);
});

/**
 * Creates a highlight. The quote must be in the item's canonical content: at the given position,
 * or found by quote and context when there is none (a client without the text model).
 */
api.post("/items/:id/highlights", async (c) => {
  const body = CreateHighlight.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const created = await highlightQuote(
    c.env,
    new Library(c.env.DB, c.var.userId),
    c.req.param("id"),
    body.data,
  );
  if ("error" in created) {
    if (created.error === "missing") return c.json({ error: "not found" }, 404);
    if (created.error === "processing")
      return c.json({ error: "the item is still being processed", status: created.status }, 409);
    return c.json({ error: "quote not found in the item's content" }, 422);
  }
  c.executionCtx.waitUntil(
    resurfaceRelated(c.env.DB, c.var.userId, c.req.param("id"), "highlighted").catch(() => []),
  );
  return c.json(created, 201);
});

/**
 * Captures an image, a region of a PDF page or a moment in a video (decision 217). The capture is a
 * highlight; its description is written in the connect stage.
 */
api.post("/items/:id/captures", async (c) => {
  const body = CreateCapture.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  try {
    const created = await createCapture(
      c.env,
      new Library(c.env.DB, c.var.userId),
      c.req.param("id"),
      body.data,
    );
    c.executionCtx.waitUntil(
      resurfaceRelated(c.env.DB, c.var.userId, c.req.param("id"), "highlighted").catch(() => []),
    );
    return c.json(created satisfies HighlightCreated, 201);
  } catch (error) {
    if (error instanceof CaptureError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});

/** A capture's stored image: the captured image, the PDF region or the video frame. */
api.get("/highlights/:id/media", async (c) => {
  const media = await new Highlights(c.env.DB, c.var.userId).mediaOf(c.req.param("id"));
  const object = media
    ? await c.env.SNAPSHOTS.get(media.key, { onlyIf: unlessKept(c.req.raw) })
    : null;
  if (!media || !object) return c.json({ error: "not found" }, 404);
  return imageResponse(object, media.mediaType);
});

/** An image kept from an item's file, such as a picture in an EPUB, shown in the reading view. */
api.get("/items/:id/assets/:name", async (c) => {
  const id = c.req.param("id");
  if (!(await new Library(c.env.DB, c.var.userId).getItem(id)))
    return c.json({ error: "not found" }, 404);
  const name = c.req.param("name");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return c.json({ error: "not found" }, 404);
  const object = await c.env.SNAPSHOTS.get(assetKey(c.var.userId, id, name), {
    onlyIf: unlessKept(c.req.raw),
  });
  if (!object) return c.json({ error: "not found" }, 404);
  return imageResponse(object, object.httpMetadata?.contentType ?? "application/octet-stream");
});

/** The types a saved file is served as inline: documents the reader opens and media it plays. */
const SERVED_FILE_TYPE =
  /^(application\/pdf|application\/epub\+zip|audio\/[\w.+-]+|video\/[\w.+-]+)$/i;

/**
 * Headers that keep a saved file from running as a page of the API's origin (issue #243). Its
 * type came from another server or from an upload, so anything but a document or media type the
 * app uses is served as a download, and the browser is told not to sniff or run it either way.
 */
export function fileTypeHeaders(stored: string | undefined): Record<string, string> {
  const type = (stored ?? "").split(";")[0]?.trim() ?? "";
  const safe = SERVED_FILE_TYPE.test(type);
  return {
    "Content-Type": safe ? type.toLowerCase() : "application/octet-stream",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    ...(safe ? {} : { "Content-Disposition": "attachment" }),
  };
}

/** How long a browser keeps a file and a picture before it asks whether they changed. */
const FILE_KEPT = "private, max-age=3600";
const PICTURE_KEPT = "private, max-age=86400";

/**
 * What R2 is asked with a browser's `If-None-Match`: it then answers without a body when the
 * browser's copy is the file as it is. Only that header is passed on: no answer carries a date
 * to compare, and R2 would answer the others' "no" in the same way.
 */
function unlessKept(request: Request): Headers {
  const kept = request.headers.get("If-None-Match");
  // A proxy on the way may have marked the tag as weak; the bytes are the same.
  return new Headers(kept ? { "If-None-Match": kept.replaceAll('W/"', '"') } : {});
}

/** The answer for a copy that is still right: 304, with nothing to download. */
const stillKept = (object: R2Object, kept: string) =>
  new Response(null, { status: 304, headers: { ETag: object.httpEtag, "Cache-Control": kept } });

function imageResponse(object: R2ObjectBody | R2Object, contentType: string): Response {
  if (!("body" in object)) return stillKept(object, PICTURE_KEPT);
  return new Response(object.body, {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(object.size),
      "Cache-Control": PICTURE_KEPT,
      // An SVG is shown as an image, never run as a page of this origin.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
      ETag: object.httpEtag,
    },
  });
}

/** Asks again for a capture's description that could not be made (decision 1899). */
api.post("/highlights/:id/describe", async (c) => {
  const highlight = await new Highlights(c.env.DB, c.var.userId).get(c.req.param("id"));
  if (!highlight) return c.json({ error: "not found" }, 404);
  const library = new Library(c.env.DB, c.var.userId);
  if ((await library.getItem(highlight.itemId))?.doNotProcess)
    return c.json({ error: "the item is marked do not process" }, 409);
  if (!(await describeAgain(c.env, library, highlight)))
    return c.json({ error: "there is no description to make again" }, 409);
  return c.body(null, 202);
});

api.delete("/highlights/:id", async (c) => {
  const highlights = new Highlights(c.env.DB, c.var.userId);
  const highlight = await highlights.get(c.req.param("id"));
  const note = highlight ? await highlights.noteOf(highlight.id) : null;
  const media = highlight?.capture ? await highlights.mediaOf(highlight.id) : null;
  const removed = await highlights.remove(c.req.param("id"));
  // A deleted highlight is never restored, so a capture's media goes with it, and so do its
  // vectors and its note's (#261).
  // A file that does not go now goes with the highlight's row, thirty days from here (retention).
  if (removed && media)
    await deleteStored({ DB: c.env.DB, SNAPSHOTS: c.env.SNAPSHOTS }, c.var.userId, media.key).catch(
      (error) => console.error("deleting a capture's picture failed", error),
    );
  // Best effort: the highlight is gone either way, and its mark is still withdrawn below.
  if (removed)
    await deleteVectors(c.env.VECTORS, [
      { kind: "highlight", id: c.req.param("id") },
      ...(note ? [{ kind: "note" as const, id: note.id }] : []),
    ]).catch((error) => console.error("deleting a highlight's vectors failed", error));
  if (highlight)
    await withdrawMark(c.env.DB, c.var.userId, {
      type: "highlight",
      id: highlight.id,
      label: `“${highlight.quote.slice(0, 80)}”`,
      noteId: note?.id ?? null,
    });
  return removed ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

api.post("/notes", async (c) => {
  const body = CreateNote.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const library = new Library(c.env.DB, c.var.userId);
  const note = await new Highlights(c.env.DB, c.var.userId).addNote(
    body.data.targetType,
    body.data.targetId,
    body.data.body,
    async (id) => (await library.getItem(id)) !== null,
  );
  if (note === "missing") return c.json({ error: "not found" }, 404);
  if (note === "exists") return c.json({ error: "this highlight already has a note" }, 409);
  await indexNoteLater(c.env, c.var.userId, note.id);
  return c.json(note, 201);
});

api.patch("/notes/:id", async (c) => {
  const body = UpdateNote.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const note = await new Highlights(c.env.DB, c.var.userId).editNote(
    c.req.param("id"),
    body.data.body,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  if (note) await indexNoteLater(c.env, c.var.userId, note.id);
  return note ? c.json(note) : c.json({ error: "not found" }, 404);
});

api.delete("/notes/:id", async (c) => {
  const highlights = new Highlights(c.env.DB, c.var.userId);
  const note = await highlights.getNote(c.req.param("id"));
  const removed = await highlights.removeNote(c.req.param("id"));
  if (removed) await indexNoteLater(c.env, c.var.userId, c.req.param("id"));
  if (note && note.targetType !== "page")
    await withdrawMark(c.env.DB, c.var.userId, {
      type: "note",
      id: note.id,
      label: `your note “${note.body.slice(0, 80)}”`,
    });
  return removed ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/** Collections, most recently used first (the save confirmation offers them as chips). */
api.get("/collections", async (c) => {
  const collections = new Collections(c.env.DB, c.var.userId);
  const item = c.req.query("for");
  const body: CollectionList = {
    collections: await collections.listWithCounts(),
    suggested: item
      ? await collections.suggest(item, (c.req.query("title") ?? "").slice(0, 300))
      : [],
  };
  return c.json(body);
});

/** Creates a Collection; a name that exists already (in any letter case) returns that one. */
api.post("/collections", async (c) => {
  const body = CreateCollection.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const { collection, created } = await new Collections(c.env.DB, c.var.userId).create(
    body.data.name,
  );
  return c.json(collection, created ? 201 : 200);
});

api.get("/items/:id/collections", async (c) => {
  const id = c.req.param("id");
  if (!(await new Library(c.env.DB, c.var.userId).getItem(id)))
    return c.json({ error: "not found" }, 404);
  const collectionIds = await new Collections(c.env.DB, c.var.userId).ofItem(id);
  return c.json({ collectionIds } satisfies ItemCollections);
});

/** Puts an item in exactly the given Collections. */
api.put("/items/:id/collections", async (c) => {
  const body = ItemCollections.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const id = c.req.param("id");
  if (!(await new Library(c.env.DB, c.var.userId).getItem(id)))
    return c.json({ error: "not found" }, 404);
  const collectionIds = await new Collections(c.env.DB, c.var.userId).setForItem(
    id,
    body.data.collectionIds,
  );
  if (!collectionIds) return c.json({ error: "collection not found" }, 404);
  return c.json({ collectionIds } satisfies ItemCollections);
});

api.get("/collections/:id", async (c) => {
  const collections = new Collections(c.env.DB, c.var.userId);
  const collection = await collections.get(c.req.param("id"));
  if (!collection) return c.json({ error: "not found" }, 404);
  return c.json({
    collection,
    items: await collections.items(collection.id),
  } satisfies CollectionDetail);
});

/** Renames a Collection or sets its "not for publication" flag. */
api.patch("/collections/:id", async (c) => {
  const body = CollectionUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const result = await new Collections(c.env.DB, c.var.userId).update(
    c.req.param("id"),
    body.data,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  if (result === "missing") return c.json({ error: "not found" }, 404);
  if (result === "taken") return c.json({ error: "another Collection has that name" }, 409);
  return c.json(result);
});

/** Removes a Collection. Its items stay in the library. */
api.delete("/collections/:id", async (c) => {
  const removed = await new Collections(c.env.DB, c.var.userId).remove(c.req.param("id"));
  return removed ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/** Undo of a removal: the Collection and what it held come back together (#876). */
api.post("/collections/:id/restore", async (c) => {
  const result = await new Collections(c.env.DB, c.var.userId).restore(c.req.param("id"));
  if (result === "missing") return c.json({ error: "not found" }, 404);
  if (result === "taken") return c.json({ error: "another Collection has that name" }, 409);
  return c.json(result);
});

api.post("/collections/:id/items", async (c) => {
  const body = AddToCollection.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const collections = new Collections(c.env.DB, c.var.userId);
  if (
    !(await collections.get(c.req.param("id"))) ||
    !(await new Library(c.env.DB, c.var.userId).getItem(body.data.itemId))
  )
    return c.json({ error: "not found" }, 404);
  await collections.addItem(
    c.req.param("id"),
    body.data.itemId,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  return c.body(null, 204);
});

api.delete("/collections/:id/items/:itemId", async (c) => {
  const removed = await new Collections(c.env.DB, c.var.userId).removeItem(
    c.req.param("id"),
    c.req.param("itemId"),
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  return removed ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/** Sets the flags the owner controls: "not for publication" and "do not process". */
api.patch("/items/:id", async (c) => {
  const body = ItemUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const library = new Library(c.env.DB, c.var.userId);
  const marked =
    body.data.doNotProcess === false && (await library.getItem(c.req.param("id")))?.doNotProcess;
  const item = await library.update(
    c.req.param("id"),
    body.data,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  // Its text is no longer looked through by meaning (decision 1855). Best effort: the choice is
  // kept, and a result of such an item never shows a passage.
  if (body.data.doNotProcess && item?.doNotProcess)
    await removePassages(c.env.DB, c.env.VECTORS, c.var.userId, item.id).catch((error) =>
      console.error("passages not removed", item.id, error),
    );
  if (!item) return c.json({ error: "not found" }, 404);
  // No longer "do not process": it is summarised now (decision 1842). Only when this request took
  // the mark off: an item with too little text stays without, and is not read at each repeat.
  if (marked && (await waitsForSummary(library, item))) {
    await enrichNow(c.env, library, item.id);
    return c.json((await library.getItem(item.id)) ?? item);
  }
  return c.json(item);
});

/** Whether an item that may be read by a model has no summary and none on its way. */
async function waitsForSummary(library: Library, item: Item): Promise<boolean> {
  if (item.doNotProcess || item.status !== "ready") return false;
  if (item.enrichment === "skipped") return true;
  if (item.enrichment !== "pending") return false;
  const job = await library.jobStatus(item.id, "enrich");
  return job !== "queued" && job !== "running";
}

async function enrichNow(env: Env, library: Library, itemId: string): Promise<void> {
  await env.DB.batch(library.enrichAgain(itemId));
  await env.INGEST.send({
    stage: "enrich",
    userId: library.userId,
    itemId,
  } satisfies PipelineMessage);
}

/** Summary, key points, "why this matters to you", tags and Topics of an item. */
api.get("/items/:id/enrichment", async (c) => {
  const id = c.req.param("id");
  if (!(await new Library(c.env.DB, c.var.userId).getItem(id)))
    return c.json({ error: "not found" }, 404);
  return c.json(await itemEnrichment(c.env.DB, c.var.userId, id));
});

/** Runs enrichment again (for an item enriched before a model or prompt changed, or one that failed). */
api.post("/items/:id/enrich", async (c) => {
  const library = new Library(c.env.DB, c.var.userId);
  const item = await library.getItem(c.req.param("id"));
  if (!item) return c.json({ error: "not found" }, 404);
  if (item.doNotProcess) return c.json({ error: "the item is marked do not process" }, 409);
  if (item.status !== "ready") return c.json({ error: "the item is still being processed" }, 409);
  await enrichNow(c.env, library, item.id);
  return c.body(null, 202);
});

api.get("/items/:id/links", async (c) => {
  const id = c.req.param("id");
  if (!(await new Library(c.env.DB, c.var.userId).getItem(id)))
    return c.json({ error: "not found" }, 404);
  const links = await new Knowledge(c.env.DB, c.var.userId).itemLinks(id);
  return c.json({ links } satisfies LinkList);
});

api.get("/highlights/:id/links", async (c) => {
  const id = c.req.param("id");
  if (!(await new Highlights(c.env.DB, c.var.userId).get(id)))
    return c.json({ error: "not found" }, 404);
  const links = await new Knowledge(c.env.DB, c.var.userId).links([{ type: "highlight", id }]);
  return c.json({ links } satisfies LinkList);
});

/** Dismisses a link (or restores it). */
api.patch("/links/:id", async (c) => {
  const body = LinkUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const found = await new Knowledge(c.env.DB, c.var.userId).setDismissed(
    c.req.param("id"),
    body.data.dismissed,
  );
  return found ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/** The relationship catalogue. */
api.get("/relation-types", async (c) =>
  c.json({ relationTypes: await new Knowledge(c.env.DB, c.var.userId).relationTypes() }),
);

api.get("/topics", async (c) =>
  c.json({ topics: await new Knowledge(c.env.DB, c.var.userId).topics() } satisfies TopicList),
);

api.get("/topics/:id", async (c) => {
  const found = await new Knowledge(c.env.DB, c.var.userId).topicItems(c.req.param("id"));
  return found ? c.json(found) : c.json({ error: "not found" }, 404);
});

/** The Encyclopedia's home: pages by kind and Topic, and the latest changes (decision 213). */
api.get("/encyclopedia", async (c) => {
  // A page for a Topic that has none waits while the library is on its way into its store.
  if (!isClosed(c.env.DB)) await syncTopicPages(c.env.DB, c.var.userId, c.env.VECTORS);
  return c.json(
    (await new Encyclopedia(c.env.DB, c.var.userId).index()) satisfies EncyclopediaIndex,
  );
});

api.get("/page-kinds", async (c) =>
  c.json({ kinds: await new Encyclopedia(c.env.DB, c.var.userId).kinds() } satisfies PageKindList),
);

api.get("/pages", async (c) => {
  const query = PageListQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid query", issues: query.error.issues }, 400);
  try {
    return c.json(await new Encyclopedia(c.env.DB, c.var.userId).list(query.data));
  } catch (error) {
    if (error instanceof RangeError) return c.json({ error: error.message }, 400);
    throw error;
  }
});

api.get("/pages/:id", async (c) => {
  const page = await new Encyclopedia(c.env.DB, c.var.userId).get(c.req.param("id"));
  return page ? c.json(page satisfies Page) : c.json({ error: "not found" }, 404);
});

/** One kept version of a page: what it said, and what it changed. */
api.get("/pages/:id/revisions/:revision", async (c) => {
  const version = await new Encyclopedia(c.env.DB, c.var.userId).version(
    c.req.param("id"),
    Number(c.req.param("revision")),
  );
  return version ? c.json(version satisfies PageVersion) : c.json({ error: "not found" }, 404);
});

/** The owner puts a page back to what a version of it said. */
api.post("/pages/:id/revisions/:revision/restore", async (c) => {
  const id = c.req.param("id");
  const result = await new EncyclopediaActions(c.env.DB, c.var.userId, null, {
    role: "owner",
    origin: null,
  }).putBack(id, Number(c.req.param("revision")));
  if (result === "missing") return c.json({ error: "not found" }, 404);
  if ("error" in result) return c.json({ error: result.error }, 409);
  // The page is changed by now; only meaning-based search would miss this.
  await embedPage(c.env, c.var.userId, id).catch((error) =>
    console.error("embedding a page put back failed", id, error),
  );
  const page = await new Encyclopedia(c.env.DB, c.var.userId).get(id);
  return page ? c.json(page satisfies Page) : c.json({ error: "not found" }, 404);
});

/** The page is on screen. A read of it is no sign of that: the app reads ahead, and again. */
api.post("/pages/:id/opened", async (c) => {
  const there = await new Encyclopedia(c.env.DB, c.var.userId).recordOpened(c.req.param("id"));
  return there ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/**
 * The owner comments on a passage or a whole page (a Topic through its Topic page). The owner
 * never edits a page: the Librarian answers the comment with a revision and a reply (decision 216).
 */
api.post("/pages/:id/comments", async (c) => {
  const body = CreateComment.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const comment = await new Comments(c.env.DB, c.var.userId).create(c.req.param("id"), body.data);
  if (comment === "missing") return c.json({ error: "not found" }, 404);
  await askAboutComment(c.env, c.var.userId, comment.id);
  return c.json(comment, 201);
});

/** The owner's reply reopens the thread, and the Librarian answers again. */
api.post("/comments/:id/replies", async (c) => {
  const body = CommentReply.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const comment = await new Comments(c.env.DB, c.var.userId).reply(
    c.req.param("id"),
    body.data.body,
  );
  if (comment === "missing") return c.json({ error: "not found" }, 404);
  await askAboutComment(c.env, c.var.userId, comment.id);
  return c.json(comment);
});

/** One search box: keyword and meaning-based matches, filtered by type, Topic and Collection. */
api.get("/search", async (c) => {
  const query = SearchQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid query", issues: query.error.issues }, 400);
  const { q, type, topic, collection, kind, limit } = query.data;
  return c.json(
    await search(
      c.env.DB,
      c.env.VECTORS,
      await modelsFor(c.env, c.var.userId),
      c.var.userId,
      q,
      { type, topic, collection, kind, patience: TYPING_PATIENCE },
      limit,
    ),
  );
});

/** The kinds of source Feeds can subscribe to, each with its subscription form. */
api.get("/connectors", (c) => c.json({ connectors: connectorList() } satisfies ConnectorList));

/** Subscriptions, newest first. */
api.get("/sources", async (c) =>
  c.json({
    sources: await new Periodicals(c.env.DB, c.var.userId).listSources(),
  } satisfies SourceList),
);

/**
 * Subscribes. The first check runs in the queue; until then the source is "pending". The same
 * address again returns the existing subscription.
 */
api.post("/sources", async (c) => {
  const body = Subscribe.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const result = await new Periodicals(c.env.DB, c.var.userId).subscribe(
    body.data.kind,
    body.data.settings,
  );
  if ("error" in result) return c.json({ error: result.error }, 422);
  if (result.created) await queueCheck(c.env, c.var.userId, result.source.id);
  return c.json(result.source, result.created ? 201 : 200);
});

/**
 * How many of the minute's link checks one look for a site's sources counts as. A look reads 24
 * addresses at most (`MAX_READS` in the feed connector) and most read under ten.
 */
const DISCOVERY_CHECKS = 12;

/**
 * The sources an address leads to (decision 1010), for the owner to choose from before
 * subscribing. Reads public pages and keeps nothing.
 */
api.post("/sources/discover", async (c) => {
  const body = Subscribe.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  if (!(await checksWithin(c.env, c.var.userId, DISCOVERY_CHECKS))) return tooMany(c);
  const result = await new Periodicals(c.env.DB, c.var.userId).discover(
    body.data.kind,
    body.data.settings,
  );
  if ("error" in result) return c.json({ error: result.error }, 422);
  return c.json(result satisfies SourceDiscovery);
});

/** How many of the minute's link checks making a source of a page counts as. */
const MAKING_CHECKS = 24;

/**
 * Makes a source of a page that leads to none (decision 1012), for the owner to look at before
 * subscribing with `POST /sources`.
 */
api.post("/sources/make", async (c) => {
  const body = Subscribe.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  if (!(await checksWithin(c.env, c.var.userId, MAKING_CHECKS))) return tooMany(c);
  const result = await makeSource(c.env, c.var.userId, body.data.kind, body.data.settings);
  if ("error" in result) return c.json({ error: result.error }, result.status);
  return c.json(result satisfies SourceDiscovery);
});

/** Renames a folder of sources, or takes it apart (decision 1689). */
api.post("/sources/folder", async (c) => {
  const body = FolderUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const sources = await new Periodicals(c.env.DB, c.var.userId).updateFolder(body.data);
  return sources
    ? c.json({ sources } satisfies FolderUpdated)
    : c.json({ error: "not found" }, 404);
});

/**
 * Checks a folder's sources or all of them now, as one request (decision 1681): a list of hundreds
 * of feeds asked for one by one would use up the member's minute.
 */
api.post("/sources/check", async (c) => {
  const body = CheckSources.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const sources = await new Periodicals(c.env.DB, c.var.userId).sourcesToCheck(body.data);
  if (body.data.source && !sources.length) return c.json({ error: "not found" }, 404);
  await queueChecks(c.env, c.var.userId, sources);
  return c.json({ sources } satisfies SourcesChecked, 202);
});

/**
 * Imports a connector's list of subscriptions (OPML for feeds, decision 438): each one not yet
 * followed is subscribed to with its name and folder, and its first check is queued.
 */
api.post("/sources/import", async (c) => {
  const query = SourceListQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid query", issues: query.error.issues }, 400);
  if (Number(c.req.header("content-length") ?? 0) > MAX_LIST_FILE_BYTES)
    return c.json({ error: "the file is too large" }, 413);
  // Read with a cap: a body sent without a length is stopped at the limit (PR 157 review).
  const file = await cappedBytes(c.req.raw, MAX_LIST_FILE_BYTES);
  if (file === null) return c.json({ error: "the file is too large" }, 413);
  const text = new TextDecoder().decode(file);
  const result = await new Periodicals(c.env.DB, c.var.userId).importList(query.data.kind, text);
  if ("error" in result) return c.json({ error: result.error }, 422);
  await queueChecks(c.env, c.var.userId, result.created);
  return c.json({ sources: result.sources } satisfies SourceImport);
});

/** The subscriptions of one kind as the connector's list file, to download. */
api.get("/sources/export", async (c) => {
  const query = SourceListQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid query", issues: query.error.issues }, 400);
  const file = await new Periodicals(c.env.DB, c.var.userId).exportList(query.data.kind);
  if (!file) return c.json({ error: "this kind of source has no list to export" }, 404);
  return c.body(file.body, 200, {
    "Content-Type": file.mediaType,
    "Content-Disposition": `attachment; filename="${file.filename}"`,
  });
});

api.get("/sources/:id", async (c) => {
  const source = await new Periodicals(c.env.DB, c.var.userId).getSource(c.req.param("id"));
  return source ? c.json(source) : c.json({ error: "not found" }, 404);
});

/** The owner's settings of a subscription: name, folder and which version opens first. */
api.patch("/sources/:id", async (c) => {
  const body = SourceUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const source = await new Periodicals(c.env.DB, c.var.userId).updateSource(
    c.req.param("id"),
    body.data,
  );
  return source ? c.json(source) : c.json({ error: "not found" }, 404);
});

/** Checks a source now instead of at its next scheduled time. */
api.post("/sources/:id/check", async (c) => {
  const source = await new Periodicals(c.env.DB, c.var.userId).getSource(c.req.param("id"));
  if (!source) return c.json({ error: "not found" }, 404);
  await queueCheck(c.env, c.var.userId, source.id);
  return c.body(null, 202);
});

/** Unsubscribes. Saved entries stay in the library. */
api.delete("/sources/:id", async (c) => {
  const removed = await new Periodicals(c.env.DB, c.var.userId).unsubscribe(c.req.param("id"));
  return removed ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/** Entries, newest first, of every source or one. Entries are not items. */
api.get("/entries", async (c) => {
  const query = EntryQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid query", issues: query.error.issues }, 400);
  try {
    return c.json(await new Periodicals(c.env.DB, c.var.userId).listEntries(query.data));
  } catch (error) {
    if (error instanceof RangeError) return c.json({ error: error.message }, 400);
    throw error;
  }
});

/**
 * Marks as read every unread entry of a source, a folder or all, that arrived by `before`: the
 * entries the owner had in the list. Or marks the entries it names, read or unread.
 */
api.post("/entries/read", async (c) => {
  const body = EntriesRead.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const feeds = new Periodicals(c.env.DB, c.var.userId);
  const made = madeAt(c.req.header(CHANGE_AGE), Date.now());
  return c.json(
    ("ids" in body.data
      ? { marked: await feeds.markTheseRead(body.data.ids, body.data.read, made) }
      : await feeds.markAllRead(body.data, made)) satisfies MarkedRead,
  );
});

api.get("/entries/:id", async (c) => {
  const entry = await new Periodicals(c.env.DB, c.var.userId).getEntry(c.req.param("id"));
  return entry ? c.json(entry) : c.json({ error: "not found" }, 404);
});

/**
 * An entry's content as blocks (decision 431): the version the source's setting opens first, or
 * the one asked for. The page version is extracted on first asking, without a model.
 */
api.get("/entries/:id/content", async (c) => {
  const query = EntryContentQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid query", issues: query.error.issues }, 400);
  const content = await entryContent(c.env.DB, c.var.userId, c.req.param("id"), query.data);
  if (content === "missing") return c.json({ error: "not found" }, 404);
  if (content === "expired") return c.json({ error: "this entry has expired" }, 410);
  return c.json(content);
});

/** Marks an entry read or unread for the owner. */
api.post("/entries/:id/read", async (c) => {
  const body = MarkRead.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const entry = await new Periodicals(c.env.DB, c.var.userId).markRead(
    c.req.param("id"),
    body.data.read,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  return entry ? c.json(entry) : c.json({ error: "not found" }, 404);
});

/**
 * Saves an entry: its address is saved as an item through the normal pipeline, exactly as a
 * save from the extension without page content. Saving it again returns the same item.
 */
api.post("/entries/:id/save", async (c) => {
  const refusal = await savingRefused(c.env, c.var.userId);
  if (refusal) return refuseSave(c, refusal);
  const result = await saveEntry(
    c.env,
    c.var.userId,
    c.req.param("id"),
    undefined,
    undefined,
    madeAt(c.req.header(CHANGE_AGE), Date.now()),
  );
  if (result === "missing") return c.json({ error: "not found" }, 404);
  if ("error" in result) return c.json({ error: result.error, id: result.itemId }, 503);
  return c.json(
    { entry: result.entry, itemId: result.itemId } satisfies EntrySaved,
    result.created ? 201 : 200,
  );
});

/** The Librarian's activity log, newest first. */
api.get("/activity", async (c) => {
  const query = ActivityQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid query", issues: query.error.issues }, 400);
  const { before, about, role } = query.data;
  try {
    return c.json(await new Activities(c.env.DB, c.var.userId).list(50, before, { about, role }));
  } catch (error) {
    if (error instanceof RangeError) return c.json({ error: error.message }, 400);
    throw error;
  }
});

/** Undoes an agent action with one tap. */
api.post("/activity/:id/undo", async (c) => {
  const result = await new Activities(c.env.DB, c.var.userId).undo(c.req.param("id"), c.env);
  if (result === "missing") return c.json({ error: "not found" }, 404);
  if (typeof result === "string") return c.json({ error: UNDO_REFUSED[result] }, 409);
  return c.json(result);
});

/** The Bulletin: its board of cards, newest first, or (`history=true`) the card history. */
api.get("/bulletin", async (c) => {
  const query = CardQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid request", issues: query.error.issues }, 400);
  try {
    return c.json(
      await new Cards(c.env.DB, c.var.userId).list({
        history: query.data.history === "true",
        ...(query.data.before ? { before: query.data.before } : {}),
      }),
    );
  } catch (error) {
    if (error instanceof RangeError) return c.json({ error: error.message }, 400);
    throw error;
  }
});

api.get("/cards/:id", async (c) => {
  const card = await new Cards(c.env.DB, c.var.userId).get(c.req.param("id"));
  return card ? c.json(card) : c.json({ error: "not found" }, 404);
});

/** The owner takes one of a card's actions; the card leaves the board (decision 229). */
api.post("/cards/:id/act", async (c) => {
  const body = CardAct.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const result = await new Cards(c.env.DB, c.var.userId).act(
    c.env,
    c.req.param("id"),
    body.data.action,
  );
  if ("error" in result)
    return result.status === 429 ? tooMany(c) : c.json({ error: result.error }, result.status);
  return c.json(result);
});

/**
 * An error the web app did not expect (decision 1273): its class, the route and the line of the
 * built program it came from. It goes to the log, where the keeper counts it, and nowhere else:
 * not whose it was, and none of its words.
 */
api.post("/client-errors", async (c) => {
  const body = ClientError.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const { kind, place, frame } = body.data;
  logEvent({
    message: `The web app: ${kind} at ${place}`,
    "event.name": "web.error",
    kind,
    place,
    frame,
  });
  return c.body(null, 204);
});

/**
 * What went wrong in the iPhone app (decision 1390), on the same terms: names of the program's own
 * and the version, in the log for the keeper to count.
 */
api.post("/app-faults", async (c) => {
  const body = AppFaults.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  for (const fault of body.data.faults) {
    const place = faultPlace(fault);
    logEvent({
      message: `The iPhone app: ${fault.kind} at ${place}`,
      "event.name": "app.error",
      ...fault,
      place,
    });
  }
  return c.body(null, 204);
});

/**
 * The board had these cards on screen for a moment: each new one is seen, and no longer counted
 * as new (decision 823). Ids that name no new card of the owner's change nothing.
 */
api.post("/cards/seen", async (c) => {
  const body = CardsSeen.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const seen = await new Cards(c.env.DB, c.var.userId).markSeen(body.data.ids);
  return c.json({ seen } satisfies CardsMarkedSeen);
});

/** Dismissing takes a card off the board; it stays in the card history. */
api.post("/cards/:id/dismiss", async (c) => {
  const card = await new Cards(c.env.DB, c.var.userId).dismiss(c.req.param("id"));
  return card === "missing" ? c.json({ error: "not found" }, 404) : c.json(card);
});

/** Chat: the last 7 days of the one conversation with the Librarian. */
api.get("/chat", async (c) => {
  await expireAnswers(c.env, c.var.userId);
  return c.json(await new Chat(c.env.DB, c.var.userId).list());
});

/**
 * The owner says something to the Librarian, optionally about a card (Discuss). The answer is
 * written by a Librarian run; follow it on `/chat/:id/stream`, or read it again with `/chat`.
 */
api.post("/chat", async (c) => {
  const given = await c.req.json().catch(() => null);
  const body = ChatSend.safeParse(given);
  if (!body.success && typeof given?.body === "string" && given.body.trim().length > CHAT_MOST)
    return c.json({ error: "That message is too long for Chat.", issues: body.error.issues }, 400);
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  if (!(await new Ledger(c.env.DB, c.var.userId).admit("agent", "standard")))
    return c.json({ error: restingNow() }, 429);
  const cards = new Cards(c.env.DB, c.var.userId);
  if (body.data.cardId) {
    if (!(await cards.get(body.data.cardId)))
      return c.json({ error: "That card is no longer there." }, 404);
    await cards.markSeen([body.data.cardId]);
  }
  const chat = new Chat(c.env.DB, c.var.userId);
  const sent = await chat.send(body.data.body, { cardId: body.data.cardId ?? null });
  try {
    await agentRuntime(c.env).run(
      c.var.userId,
      { kind: "chat", answerId: sent.answer.id },
      `chat:${sent.answer.id}`,
    );
  } catch (error) {
    console.error("could not hand the message to the Librarian", error);
    await chat.fail(sent.answer.id, "The Librarian could not be reached. Try again.");
  }
  const answer = (await chat.message(sent.answer.id)) ?? sent.answer;
  return c.json({ message: sent.message, answer } satisfies ChatSent, 202);
});

/** An answer as it is written, as server-sent events (`chat-stream.ts`). */
api.get("/chat/:id/stream", async (c) => {
  const id = c.req.param("id");
  await expireAnswers(c.env, c.var.userId, id);
  const answer = await chatStream(c.env, c.var.userId, id, c.req.raw.signal);
  return answer ?? c.json({ error: "not found" }, 404);
});

/** Saves an answer as an answer page; what came from outside the library is left out. */
api.post("/chat/:id/page", async (c) => {
  const chat = new Chat(c.env.DB, c.var.userId);
  const answer = await chat.message(c.req.param("id"));
  if (answer?.author !== "librarian") return c.json({ error: "not found" }, 404);
  if (answer.status !== "done") return c.json({ error: "the answer is not written yet" }, 409);
  if (answer.pageId)
    return c.json({ pageId: answer.pageId, message: answer } satisfies ChatSaved, 201);
  const question = answer.replyTo ? await chat.message(answer.replyTo) : null;
  const saved = await saveAnswerPage(c.env.DB, c.var.userId, answer, question?.body ?? "");
  if ("error" in saved) return c.json({ error: saved.error }, 422);
  // Two saves at once (a double tap) each made a page: the first recorded keeps it, and the other
  // page is taken back by undoing its creation, so no second page is left to bring back (#262).
  if (!(await chat.savedAs(answer.id, saved.pageId)))
    await new Activities(c.env.DB, c.var.userId).undo(saved.activityId);
  const message = (await chat.message(answer.id)) ?? answer;
  const pageId = message.pageId ?? saved.pageId;
  return c.json({ pageId, message } satisfies ChatSaved, 201);
});

/** Acquisitions: what the Librarian suggests, pending first. */
api.get("/acquisitions", async (c) => {
  const state = c.req.query("state");
  const parsed = state === undefined ? undefined : AcquisitionState.safeParse(state);
  if (parsed && !parsed.success) return c.json({ error: "invalid state" }, 400);
  return c.json({
    acquisitions: await new Acquisitions(c.env.DB, c.var.userId).list(parsed?.data),
  } satisfies AcquisitionList);
});

/** Accepting saves the suggestion through the normal pipeline. */
api.post("/acquisitions/:id/accept", async (c) => {
  const acquisitions = new Acquisitions(c.env.DB, c.var.userId);
  const acquisition = await acquisitions.get(c.req.param("id"));
  if (!acquisition) return c.json({ error: "not found" }, 404);
  if (acquisition.state === "accepted" && acquisition.itemId)
    return c.json({ acquisition, itemId: acquisition.itemId } satisfies AcquisitionAccepted);
  if (acquisition.state !== "pending")
    return c.json({ error: `already ${acquisition.state}` }, 409);
  const refusal = await savingRefused(c.env, c.var.userId);
  if (refusal) return refuseSave(c, refusal);
  const accepted = await acceptAcquisition(c.env, c.var.userId, acquisition);
  if (accepted === "taken") return c.json({ error: "already being accepted" }, 409);
  if (accepted === "gone") return c.json({ error: "the entry is gone" }, 410);
  if ("error" in accepted) return c.json({ error: accepted.error, id: accepted.itemId }, 503);
  return c.json(
    { acquisition: accepted.acquisition, itemId: accepted.itemId } satisfies AcquisitionAccepted,
    201,
  );
});

/** Declining is remembered: the Librarian never suggests the address again. */
api.post("/acquisitions/:id/decline", async (c) => {
  const acquisitions = new Acquisitions(c.env.DB, c.var.userId);
  const acquisition = await acquisitions.get(c.req.param("id"));
  if (!acquisition) return c.json({ error: "not found" }, 404);
  if (acquisition.state === "declined") return c.json(acquisition);
  if (acquisition.state !== "pending")
    return c.json({ error: `already ${acquisition.state}` }, 409);
  const declined = await acquisitions.decide(acquisition.id, "declined", null);
  if (declined === "taken") return c.json({ error: "it is being accepted" }, 409);
  return c.json(declined);
});

api.get("/membership", async (c) => c.json(await new Members(c.env.DB, c.var.userId).get()));

api.get("/membership/card", async (c) => {
  const card = await new Members(c.env.DB, c.var.userId).card();
  return card ? c.json(card) : c.json({ error: "not found" }, 404);
});

api.patch("/membership", async (c) => {
  const body = MembershipUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  return c.json(await new Members(c.env.DB, c.var.userId).update(body.data));
});

// A member deletes their own account (milestone 19, criterion 12): it closes at once and is gone
// for good after 30 days; signing in before then keeps it. The member types the account's name,
// so no stray call closes an account.
api.post("/membership/leave", async (c) => {
  // Only the web app's own session: the token the extension keeps for months closes no account.
  if (bearer(c.req.header("Authorization")))
    return c.json({ error: "Delete your account in the web app, at the end of Membership." }, 403);
  const body = LeaveRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const me = await c.env.DB.prepare("SELECT name FROM users WHERE id = ?")
    .bind(c.var.userId)
    .first<{ name: string }>();
  if (!me || body.data.name.trim() !== me.name.trim())
    return c.json({ error: "Type the name of your account to delete it." }, 400);
  const left = await leave(c.env.DB, c.var.userId);
  if ("error" in left) return c.json({ error: left.error }, left.status);
  c.executionCtx.waitUntil(tellClosed(c.env, c.var.userId, "member", left.removalAt));
  // Its sessions are refused from now on; they are kept, so keeping the account restores them.
  forgetSessions();
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  return c.json(left);
});

// Everything a member keeps here, to take away (milestone 20, decision 965). Only in the web app:
// the extension's token reads no whole library. An archive is a plain link's download, so a
// refusal sends the browser back to the page with the link, which says why.
api.get("/membership/export", async (c) => {
  if (!webSession(c)) return c.json({ error: EXPORT_IN_APP }, 403);
  if (!(await withinLimit(c.env, "EXPORT_LIMIT", c.var.userId))) return tooMany(c);
  return c.json(await exportPlan(c.env, c.var.userId));
});

api.get("/membership/export/archive", async (c) => {
  if (!webSession(c)) return c.json({ error: EXPORT_IN_APP }, 403);
  const refuse = (why: DownloadRefusal) =>
    c.redirect(new URL(`/membership?section=data&download=${why}`, c.env.WEB_ORIGIN).href, 303);
  if (!(await withinLimit(c.env, "EXPORT_LIMIT", c.var.userId))) return refuse("busy");
  const query = ExportQuery.safeParse(c.req.query());
  const archive = query.success ? exportPart(c.env, c.var.userId, query.data.part) : null;
  if (!archive) return refuse("gone");
  return c.body(archive.body, 200, {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${archive.filename}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
});

// A message from the admin to every member (#760), until the member puts it away.
api.get("/announcement", async (c) =>
  c.json({
    announcement: await announcementFor(c.env.DB, c.var.userId),
  } satisfies AnnouncementState),
);

api.put("/announcement/seen", async (c) => {
  const body = AnnouncementSeen.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  await putAway(c.env.DB, c.var.userId, body.data.id);
  return c.json({
    announcement: await announcementFor(c.env.DB, c.var.userId),
  } satisfies AnnouncementState);
});

// What a member asks about their data (milestone 20, decision 966), answered in the portal.
api.get("/membership/data-requests", async (c) =>
  c.json({ requests: await myDataRequests(c.env.DB, c.var.userId) } satisfies DataRequestList),
);

api.post("/membership/data-requests", async (c) => {
  // As the account's other affairs: in the web app, not by the extension's token.
  if (!webSession(c))
    return c.json({ error: "Ask in the web app, under Your data in Membership." }, 403);
  const body = AskDataRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const asked = await askDataRequest(c.env.DB, c.var.userId, body.data);
  if ("error" in asked) return c.json({ error: asked.error }, asked.status);
  return c.json(asked, 201);
});

const EXPORT_IN_APP = "Download your library in the web app, under Membership.";

/** The web app's own session token: the cookie, and never the extension's or the app's token. */
const webSession = (c: Context<AppEnv>) =>
  bearer(c.req.header("Authorization")) ? undefined : getCookie(c, SESSION_COOKIE);

// The account's e-mail address (milestone 19, criterion 6). It changes only when the link sent to
// the new address is opened, which `POST /auth/email/confirm` does.
api.get("/membership/email", async (c) => c.json(await accountEmail(c.env.DB, c.var.userId)));

api.post("/membership/email", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  // Only the web app's own session, and one whose passkey checked who was using it a moment ago.
  const asked = await askEmailChange(
    c.env,
    c.var.userId,
    await wayCheck(c.env.DB, c.var.userId, webSession(c)),
    body,
  );
  // 403: no such check in the last ten minutes, and the web app asks for the passkey again.
  if ("error" in asked) return c.json({ error: asked.error }, asked.status);
  return c.json(asked, 202);
});

// The Chrome extensions and iPhone apps connected to the account, each of which can be disconnected
// (#240, decision 1102). Only the web app's own session sees them: neither can list or end others.
const EXTENSIONS_IN_APP = "See your connected apps in the web app, under Membership.";

api.get("/membership/extensions", async (c) => {
  if (!webSession(c)) return c.json({ error: EXTENSIONS_IN_APP }, 403);
  return c.json(await extensionConnections(c.env.DB, c.var.userId));
});

api.delete("/membership/extensions/:id", async (c) => {
  if (!webSession(c)) return c.json({ error: EXTENSIONS_IN_APP }, 403);
  if (!(await disconnectExtension(c.env.DB, c.var.userId, c.req.param("id"))))
    return c.json({ error: "not found" }, 404);
  return c.json(await extensionConnections(c.env.DB, c.var.userId));
});

// The assistants connected to the account, seen and ended from the web app alone (decision 1493).
api.get("/membership/assistants", async (c) => {
  if (!webSession(c)) return c.json({ error: EXTENSIONS_IN_APP }, 403);
  return c.json(await assistantConnections(c.env.DB, c.var.userId, now()));
});

api.delete("/membership/assistants/:id", async (c) => {
  if (!webSession(c)) return c.json({ error: EXTENSIONS_IN_APP }, 403);
  if (!(await disconnectAssistant(c.env.DB, c.var.userId, c.req.param("id"), now())))
    return c.json({ error: "not found" }, 404);
  return c.json(await assistantConnections(c.env.DB, c.var.userId, now()));
});

// The ways to sign in (milestone 19, criterion 9; decisions 814, 816 and 817). A change is asked
// of the web app's own session, after a check of who is using it in the last ten minutes (the
// passkey's, or Google's for an account that signs in with nothing else): 403 otherwise, and the
// web app asks for that check again.
api.get("/membership/ways", async (c) =>
  c.json(
    await signInWays(c.env, c.var.userId, await wayCheck(c.env.DB, c.var.userId, webSession(c))),
  ),
);

api.post("/membership/passkeys/options", async (c) => {
  const options = await newPasskeyOptions(
    c.env,
    c.var.userId,
    await wayCheck(c.env.DB, c.var.userId, webSession(c)),
  );
  if ("error" in options) return c.json({ error: options.error }, options.status);
  return c.json(options);
});

api.post("/membership/passkeys/verify", async (c) => {
  const added = await addPasskey(
    c.env,
    c.var.userId,
    await wayCheck(c.env.DB, c.var.userId, webSession(c)),
    await c.req.json().catch(() => null),
  );
  if ("error" in added) return c.json({ error: added.error }, added.status);
  c.executionCtx.waitUntil(tellWays(c.env, c.var.userId, "passkey added"));
  return c.json(added, 201);
});

api.delete("/membership/passkeys/:id", async (c) => {
  const token = webSession(c);
  const removed = await removePasskey(
    c.env,
    c.var.userId,
    await wayCheck(c.env.DB, c.var.userId, token),
    c.req.param("id"),
    token ? await sha256Hex(token) : "",
  );
  if ("error" in removed) return c.json({ error: removed.error }, removed.status);
  c.executionCtx.waitUntil(tellWays(c.env, c.var.userId, "passkey removed"));
  return c.json(removed);
});

api.delete("/membership/google", async (c) => {
  const token = webSession(c);
  const removed = await removeGoogle(
    c.env,
    c.var.userId,
    await wayCheck(c.env.DB, c.var.userId, token),
    token ? await sha256Hex(token) : "",
  );
  if ("error" in removed) return c.json({ error: removed.error }, removed.status);
  c.executionCtx.waitUntil(tellWays(c.env, c.var.userId, "google removed"));
  return c.json(removed);
});

api.route("/invites", invites);

/** The learned interest profile, strongest first. */
api.get("/interests", async (c) =>
  c.json({
    interests: await new Members(c.env.DB, c.var.userId).interests(),
  } satisfies InterestProfile),
);

/** The owner corrects (or adds) a line of the profile; a null correction clears theirs. */
api.put("/interests", async (c) => {
  const body = InterestCorrection.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const { kind, key, correction } = body.data;
  return c.json(await new Members(c.env.DB, c.var.userId).correct(kind, key, correction));
});

/** What the Librarian knows about the owner (decision 325). */
api.get("/memories", async (c) =>
  c.json({ memories: await new OwnerMemories(c.env.DB, c.var.userId).list() }),
);

api.post("/memories", async (c) => {
  const body = NewOwnerMemory.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const store = new OwnerMemories(c.env.DB, c.var.userId);
  if (await store.full())
    return c.json({ error: "200 current memories kept: forget or finish one first" }, 409);
  return c.json(await store.add(body.data), 201);
});

api.patch("/memories/:id", async (c) => {
  const body = OwnerMemoryUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const memory = await new OwnerMemories(c.env.DB, c.var.userId).update(
    c.req.param("id"),
    body.data,
  );
  if (memory === "replaced")
    return c.json({ error: "this memory was replaced; correct the one that replaced it" }, 409);
  if (memory === "not a task") return c.json({ error: "only a task can be done or open" }, 409);
  if (memory === "a fact has no date") return c.json({ error: memory }, 409);
  if (memory === "full")
    return c.json({ error: "200 current memories kept: forget or finish one first" }, 409);
  return memory ? c.json(memory) : c.json({ error: "not found" }, 404);
});

api.delete("/memories/:id", async (c) => {
  const removed = await new OwnerMemories(c.env.DB, c.var.userId).remove(c.req.param("id"));
  return removed ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/** The Writing desk: pitches the Librarian has checked, newest first (decision 45). */
api.get("/pitches", async (c) =>
  c.json({
    pitches: await new WritingDesk(c.env.DB, c.var.userId).pitches(),
  } satisfies PitchList),
);

api.get("/pitches/:id", async (c) => {
  const pitch = await new WritingDesk(c.env.DB, c.var.userId).pitch(c.req.param("id"));
  return pitch ? c.json(pitch) : c.json({ error: "not found" }, 404);
});

/** The owner sets a pitch aside. */
api.post("/pitches/:id/dismiss", async (c) => {
  const result = await new WritingDesk(c.env.DB, c.var.userId).dismissPitch(c.req.param("id"));
  if (result === "missing") return c.json({ error: "not found" }, 404);
  if (result === "conflict") return c.json({ error: "the pitch already has a draft" }, 409);
  return c.json(result);
});

/** The owner asks for a starter draft; only then does the Publicist write one (decision 46). */
api.post("/pitches/:id/draft", async (c) => {
  const desk = new WritingDesk(c.env.DB, c.var.userId);
  const pitch = await desk.pitch(c.req.param("id"));
  if (!pitch) return c.json({ error: "not found" }, 404);
  if (pitch.draftId) return c.json(await desk.draft(pitch.draftId));
  try {
    return c.json(await agentRuntime(c.env).draft(c.var.userId, pitch.id), 201);
  } catch (error) {
    if (error instanceof AgentBudgetRefused) return c.json({ error: error.message }, 429);
    if (error instanceof DraftNotWritten) return c.json({ error: error.message }, 502);
    throw error;
  }
});

api.get("/drafts", async (c) =>
  c.json({ drafts: await new WritingDesk(c.env.DB, c.var.userId).drafts() } satisfies DraftList),
);

/** A draft of the owner's own, without a pitch. */
api.post("/drafts", async (c) => {
  const body = CreateDraft.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  return c.json(await new WritingDesk(c.env.DB, c.var.userId).createDraft(body.data), 201);
});

api.get("/drafts/:id", async (c) => {
  const draft = await new WritingDesk(c.env.DB, c.var.userId).draft(c.req.param("id"));
  return draft ? c.json(draft) : c.json({ error: "not found" }, 404);
});

/** The owner edits a draft. */
api.patch("/drafts/:id", async (c) => {
  const body = DraftUpdate.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const draft = await new WritingDesk(c.env.DB, c.var.userId).updateDraft(
    c.req.param("id"),
    body.data,
  );
  if (draft === "changed")
    return c.json({ error: "This draft was changed on another device meanwhile." }, 409);
  return draft ? c.json(draft) : c.json({ error: "not found" }, 404);
});

api.delete("/drafts/:id", async (c) => {
  const removed = await new WritingDesk(c.env.DB, c.var.userId).removeDraft(c.req.param("id"));
  return removed ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

/**
 * The owner marks a draft published and pastes its link (decision 52). Nothing is sent anywhere:
 * the owner published it themselves. A draft citing material now marked "not for publication" is
 * refused with the citations to remove.
 */
api.post("/drafts/:id/publish", async (c) => {
  const body = PublishDraft.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request", issues: body.error.issues }, 400);
  const result = await new WritingDesk(c.env.DB, c.var.userId).publish(
    c.req.param("id"),
    body.data.url,
  );
  if (result === "missing") return c.json({ error: "not found" }, 404);
  if ("blocked" in result)
    return c.json(
      { error: 'the draft cites material marked "not for publication"', citations: result.blocked },
      409,
    );
  return c.json(result);
});

/** Takes back "published": the topic may be pitched again. */
api.delete("/drafts/:id/publish", async (c) => {
  const result = await new WritingDesk(c.env.DB, c.var.userId).publish(c.req.param("id"), null);
  if (result === "missing") return c.json({ error: "not found" }, 404);
  return c.json(result);
});

/** The Librarian's latest runs with their scores (decision 322). */
api.get("/librarian/runs", async (c) => c.json(await librarianRuns(c.env.DB, c.var.userId)));

/** Sync pull: every change after `cursor`, oldest first. */
api.get("/changes", async (c) => {
  const cursor = Number(c.req.query("cursor") ?? "0");
  const limit = Math.min(Number(c.req.query("limit") ?? "500"), 1000);
  if (!Number.isInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1)
    return c.json({ error: "invalid cursor or limit" }, 400);
  return c.json(await changesSince(c.env.DB, c.var.userId, cursor, limit));
});

/** What keeps a phone's copy of the library in step (decision 1105). */
api.get("/sync", async (c) =>
  c.json((await syncPage(c.env.DB, c.var.userId, c.req.query("cursor"))) satisfies SyncPage),
);

api.route("/push", push);
api.route("/webmcp", webmcp);
app.route("/", api);
// A member's store answers with the same routes, on its own tables (decision 1005).
serveLibraryWith((request, env, ctx) => api.fetch(request, env, ctx));

/** Queues a check of a source that the member asked for. A queue that is down only delays it to the next scheduled run. */
async function queueCheck(env: Env, userId: string, sourceId: string): Promise<void> {
  await env.INGEST.send({
    stage: "check",
    userId,
    sourceId,
    asked: true,
  } satisfies PipelineMessage).catch(() => {});
}

/** Asks the queue to check many sources the member asked for, a hundred at a time (a queue batch's limit). */
async function queueChecks(env: Env, userId: string, sourceIds: string[]): Promise<void> {
  for (let i = 0; i < sourceIds.length; i += 100) {
    await env.INGEST.sendBatch(
      sourceIds.slice(i, i + 100).map((sourceId) => ({
        body: { stage: "check", userId, sourceId, asked: true } satisfies PipelineMessage,
      })),
    ).catch(() => {});
  }
}

/** Asks the pipeline to (re)embed a note for meaning-based search, or drop it when removed. */
async function indexNoteLater(env: Env, userId: string, noteId: string): Promise<void> {
  await sendOrKeep(env, { stage: "index", userId, noteId });
}

export default {
  fetch: app.fetch,
  // Admins' runs of background jobs share the pipeline's queue, after its messages (decision 370).
  // What the queue gave up on comes back through a queue of its own (decision 1082), and what
  // watches or listens has one too (decision 1987).
  queue: async (batch, env) => {
    if (batch.queue.endsWith("-dead"))
      return keepDeadLetters(
        env.DB,
        (batch as MessageBatch<PipelineMessage | JobMessage>).messages,
      );
    const messages = (batch as MessageBatch<PipelineMessage | JobMessage>).messages;
    return handleQueue(
      batch.queue.endsWith("-slow") ? messages : await passSlow(messages, env),
      env,
      (messages) => handleBatch({ messages } as unknown as MessageBatch<PipelineMessage>, env),
    );
  },
  // The cron trigger in wrangler.jsonc, every 15 minutes: stalled pipeline stages, Feeds
  // checks and expiry, the Librarian's, Publicist's and Encyclopedia's schedules, and the
  // Bulletin's housekeeping. Each step is recorded for the admin portal (decision 370).
  scheduled: async (_controller, env) => {
    await runScheduledJobs(env);
  },
} satisfies ExportedHandler<Env>;

export { AdminService } from "./admin-service";
export { Librarian } from "./agent/pi";
export { AssistantService } from "./assistant-service";
export { BenchService } from "./bench-service";
export { MemberStore } from "./store/member-store";
export { app };
