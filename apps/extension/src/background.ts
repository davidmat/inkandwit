/**
 * The service worker. A click on the toolbar button (or Alt+Shift+S) saves the page: the content
 * script captures the rendered page, the API stores it, and the page shows the confirmation. It
 * also answers the content script's requests for a page's highlights and for changes.
 */

import { MAX_CAPTURE_ALT, MAX_CAPTURE_SOURCE } from "@library/schema/inline";
import { ApiError, api, pageImage, readImageInPage } from "./api";
import { WEB_URL } from "./config";
import { connectFirst, NOT, NOT_DONE, notConnected, type Purpose, plain } from "./failures";
import {
  type Captured,
  CONNECT_ONLY,
  type Command,
  type Connection,
  type PageHighlights,
  type Reply,
  type Request,
} from "./messages";
import { forgetPages, known, lookup, remember, sync } from "./page-index";
import { forgetSession, SESSION_KEY, sessionToken } from "./session";

async function send(tabId: number, command: Command): Promise<unknown> {
  return chrome.tabs.sendMessage(tabId, command);
}

/** Whether a message found no content script in the tab, so the script is not there yet. */
function noReceiver(error: unknown): boolean {
  return /Receiving end does not exist|Could not establish connection/i.test(String(error));
}

/**
 * Sends a command to the tab's content script, injecting it first when the tab has none (the
 * extension reaches a page only when the owner acts, decision 506). Any other failure is not
 * retried, so a command is never delivered twice (#268).
 */
async function sendToPage(tabId: number, command: Command): Promise<unknown> {
  try {
    return await send(tabId, command);
  } catch (error) {
    if (!noReceiver(error)) throw error;
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["content.css"] });
    return send(tabId, command);
  }
}

/** Why a page was sent by its address alone; null when its content went with it. */
type ByAddress = Extract<Command, { type: "saved" }>["byAddress"];

async function capture(tabId: number): Promise<{ html?: string; byAddress: ByAddress }> {
  try {
    const reply = (await sendToPage(tabId, { type: "capture" })) as Reply<Captured> | undefined;
    if (!reply?.ok) return { byAddress: "unread" };
    return reply.value.html
      ? { html: reply.value.html, byAddress: null }
      : { byAddress: "too-large" };
  } catch {
    // A page the extension cannot script (the Web Store, a PDF viewer): the server fetches it.
    return { byAddress: "unread" };
  }
}

/**
 * The toolbar button's badge. Its colours are the light theme's `action` and `danger`
 * (docs/design/riso-tokens.json): the service worker cannot tell which theme the browser has, and
 * white on either reads on both.
 */
const BADGE = { busy: "#2f5ae0", done: "#2f5ae0", failed: "#c4271f" } as const;
const BADGE_TEXT = { busy: "…", done: "✓", failed: "!" } as const;

/** Says on a tab's button what happened there: the badge, and the title on hover (#777). */
async function sign(tabId: number, state: keyof typeof BADGE, title: string): Promise<void> {
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE[state] }),
    chrome.action.setBadgeTextColor({ tabId, color: "#ffffff" }),
    chrome.action.setBadgeText({ tabId, text: BADGE_TEXT[state] }),
    chrome.action.setTitle({ tabId, title }),
  ]).catch(() => {}); // The tab was closed meanwhile.
}

const isWebPage = (url: string | undefined): url is string => /^https?:/.test(url ?? "");

const SAVE_TITLE = "Save to Ink & Wit";
const NOT_CONNECTED_TITLE = "Ink & Wit is not connected. Click to connect.";
/** How long the button says that a page cannot be saved. */
const CANNOT_MS = 4000;

/** On a page that is no web page nothing can be drawn, so the button says it (#777). */
async function cannot(tabId: number, purpose: Purpose): Promise<void> {
  await sign(
    tabId,
    "failed",
    `This page cannot be ${purpose === "save" ? "saved" : "highlighted"}.`,
  );
  setTimeout(() => {
    void Promise.all([
      chrome.action.setBadgeText({ tabId, text: "" }),
      idleTitle().then((title) => chrome.action.setTitle({ tabId, title })),
    ]).catch(() => {});
  }, CANNOT_MS);
}

const idleTitle = async () => ((await sessionToken()) ? SAVE_TITLE : NOT_CONNECTED_TITLE);

/**
 * What follows from being connected or not: the button's title, and the page Chrome opens when
 * the extension is removed, which is where its connection is listed and ended (#780). That
 * address is the same for everyone and carries nothing of the session.
 */
async function showConnection(): Promise<void> {
  const connected = (await sessionToken()) !== null;
  await Promise.all([
    chrome.action.setTitle({ title: connected ? SAVE_TITLE : NOT_CONNECTED_TITLE }),
    chrome.runtime.setUninstallURL(connected ? `${WEB_URL}/membership?section=connections` : ""),
  ]);
}

/** The page whose save failed because the extension was not connected, until it is saved (#780). */
interface Waiting {
  tabId: number;
  url: string;
  title: string;
}
const WAITING = "waiting";
const waitingPage = async () =>
  ((await chrome.storage.session.get(WAITING))[WAITING] as Waiting | undefined) ?? null;

/** Tells a page that something failed; the button tells it where no message can be drawn. */
async function fail(tabId: number, purpose: Purpose, error: unknown): Promise<void> {
  const connect = notConnected(error);
  const message = connect ? connectFirst(purpose) : `${NOT[purpose]} ${plain(error)}`;
  await sign(tabId, "failed", message);
  await sendToPage(tabId, { type: "failed", message, ...(connect ? { connect } : {}) }).catch(
    async () => {
      if (connect) await openConnectPage();
    },
  );
}

/** The save under way in each tab, by the tab and its address. */
const saving = new Map<string, Promise<string | null>>();

/**
 * Saves a tab: one click, no questions (decision 13). A second click while the first save of the
 * same page is still on its way joins it, so two quick clicks send one save (#340).
 */
export function saveTab(tab: chrome.tabs.Tab, purpose: Purpose = "save"): Promise<string | null> {
  const key = `${tab.id} ${tab.url}`;
  const running = saving.get(key);
  if (running) return running;
  const save = saveOnce(tab, purpose).finally(() => saving.delete(key));
  saving.set(key, save);
  return save;
}

async function saveOnce(tab: chrome.tabs.Tab, purpose: Purpose): Promise<string | null> {
  const tabId = tab.id;
  const url = tab.url;
  if (tabId === undefined) return null;
  if (!isWebPage(url)) {
    await cannot(tabId, purpose);
    return null;
  }
  void sign(tabId, "busy", "Saving…");
  try {
    // The card first, before anything that takes time (#778).
    await sendToPage(tabId, { type: "saving" }).catch(() => {});
    // Asked before the save, which would make every page a known one.
    const [{ html, byAddress }, before] = await Promise.all([capture(tabId), known(url)]);
    const saved = await api.save(url, html);
    const kept = before === saved.id;
    // Not waited for: the list on this computer is not part of the save (#781).
    void remember(url, saved.id);
    void forgetWaiting(url);
    await sign(
      tabId,
      "done",
      kept
        ? "Already in your library"
        : byAddress
          ? "Saved to Ink & Wit by its address, not as you see it"
          : "Saved to Ink & Wit",
    );
    const shown = await sendToPage(tabId, {
      type: "saved",
      itemId: saved.id,
      itemType: saved.type,
      shelf: saved.shelf ?? null,
      kept,
      byAddress,
    }).then(
      () => true,
      () => false,
    );
    if (shown) void offerCollections(tabId, saved.id, tab.title ?? "");
    return saved.id;
  } catch (error) {
    if (notConnected(error) && purpose === "save")
      await chrome.storage.session.set({
        [WAITING]: { tabId, url, title: tab.title || url } satisfies Waiting,
      });
    await fail(tabId, purpose, error);
    return null;
  }
}

/**
 * The card's Collections, asked after the save, so the API can suggest some for the new item. A
 * page saved before keeps its Collections: the chips start from them, so a press adds, never
 * replaces, and without them the card offers none.
 */
async function offerCollections(tabId: number, itemId: string, title: string): Promise<void> {
  try {
    const [list, current] = await Promise.all([
      api.collections(itemId, title),
      api.itemCollections(itemId),
    ]);
    await sendToPage(tabId, {
      type: "collections",
      itemId,
      collections: list.collections,
      suggested: list.suggested,
      collectionIds: current.collectionIds,
    });
  } catch {
    // The page is saved; it can be filed in the app.
  }
}

/** A page that waited for a connection is saved, or another account is connected. */
async function forgetWaiting(url?: string): Promise<void> {
  const waiting = await waitingPage();
  if (waiting && (url === undefined || waiting.url === url))
    await chrome.storage.session.remove(WAITING);
}

/** Saves the page whose save waited for a connection, and shows it. */
async function saveWaiting(): Promise<boolean> {
  const waiting = await waitingPage();
  await forgetWaiting();
  if (!waiting) return false;
  const tab = await chrome.tabs.get(waiting.tabId).catch(() => null);
  // Gone, or on another page since, where the member's click no longer reaches.
  if (tab?.url !== waiting.url) return false;
  await chrome.tabs.update(waiting.tabId, { active: true });
  void saveTab(tab);
  return true;
}

/**
 * A press of the toolbar button or its shortcut. Chrome does not say which of the two it was. On
 * a page whose card is still there, it puts the keyboard into the card: nothing else can reach
 * it from the keyboard in the seconds it stays (#774). Anywhere else it saves.
 */
export async function pressed(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id !== undefined && isWebPage(tab.url)) {
    const connected = (await sessionToken()) !== null;
    const reply = (await send(tab.id, { type: "focus-card", connected }).catch(() => null)) as
      | Reply<boolean>
      | null
      | undefined;
    if (reply?.ok && reply.value) return;
  }
  await saveTab(tab);
}

/**
 * The source of an image whose address is too long to send (an inline `data:` image): the page's
 * address with a fragment naming the image by a hash of its address, so two inline images of one
 * page stay apart (#267). It never matches an `<img>`, so the reader cannot mark it as captured.
 */
export async function inlineImageSource(pageUrl: string, src: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(src));
  const hash = Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const page = new URL(pageUrl);
  const named = `${page.origin}${page.pathname}#inline-image-${hash}`;
  return named.length <= MAX_CAPTURE_SOURCE ? named : `${page.origin}/#inline-image-${hash}`;
}

/** How long a just-saved page may take to be ready for a capture, and how often to look. */
const READY_WAIT_MS = 60_000;
const READY_RETRY_MS = 2000;

/** Runs a call again while the API answers that the page, saved a moment ago, is not ready. */
async function whenReady<T>(work: () => Promise<T>): Promise<T> {
  const until = Date.now() + READY_WAIT_MS;
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409 && Date.now() < until)) throw error;
      await new Promise((resolve) => setTimeout(resolve, READY_RETRY_MS));
    }
  }
}

/**
 * Captures an image on a live page (decision 217): the page is saved first if it is not in the
 * Library yet, and the image is sent as the page reads it (so images behind the owner's sign-in
 * work), or by its address when it cannot be read. It is read inside the tab, which `activeTab`
 * lets the extension script (decision 506, #267): an image on the tab's own site goes with the
 * owner's cookies; one from another site is read only if that site allows it, else it goes by
 * its address and the server fetches it without the owner's cookies.
 */
export async function captureImage(tab: chrome.tabs.Tab, src: string): Promise<boolean> {
  const tabId = tab.id;
  const url = tab.url;
  if (tabId === undefined || !isWebPage(url) || !src) return false;
  try {
    // The page is saved first when it is new; that save says itself what stopped it.
    const itemId = (await known(url)) ?? (await saveTab(tab, "capture"));
    if (!itemId) return false;
    const alt = await sendToPage(tabId, { type: "image-alt", src })
      .then((reply) =>
        (reply as Reply<string> | undefined)?.ok ? (reply as { value: string }).value : "",
      )
      .catch(() => "");
    const image = await pageImage(tabId, src);
    // The API takes an address of up to 4,000 characters and alt text of up to 2,000 (#267): an
    // inline image read from the page is sent with a source made from the page's address instead.
    const source =
      src.length <= MAX_CAPTURE_SOURCE ? src : image ? await inlineImageSource(url, src) : null;
    if (!source) {
      await sendToPage(tabId, {
        type: "failed",
        message: `${NOT.capture} This image could not be read from the page.`,
      });
      return false;
    }
    const body = {
      kind: "image" as const,
      source,
      alt: alt.slice(0, MAX_CAPTURE_ALT),
      ...(image ? { image } : {}),
    };
    await whenReady(() =>
      api.createCapture(itemId, body as Parameters<typeof api.createCapture>[1]),
    );
    await sendToPage(tabId, { type: "captured", message: "Image captured to Ink & Wit" }).catch(
      () => {},
    );
    return true;
  } catch (error) {
    await fail(tabId, "capture", error);
    return false;
  }
}

/**
 * Highlights what is selected on a page, from the selection's menu or its shortcut (#775). Either
 * grants `activeTab`, as the toolbar button does, so the page needs no click there first. The
 * selection is kept in the page before anything else, because a save in between may take a while.
 */
export async function highlightSelection(tab: chrome.tabs.Tab): Promise<boolean> {
  const tabId = tab.id;
  const url = tab.url;
  if (tabId === undefined) return false;
  if (!isWebPage(url)) {
    await cannot(tabId, "highlight");
    return false;
  }
  try {
    const held = (await sendToPage(tabId, { type: "hold-selection" }).catch(() => null)) as
      | Reply<boolean>
      | null
      | undefined;
    if (!held) {
      // A page Chrome lets no extension script, as its PDF viewer.
      await cannot(tabId, "highlight");
      return false;
    }
    if (!held.ok || !held.value) {
      await sendToPage(tabId, { type: "told", message: "Select a passage of the page first." });
      return false;
    }
    const itemId = (await known(url)) ?? (await saveTab(tab, "highlight"));
    if (!itemId) return false;
    const reply = (await sendToPage(tabId, { type: "highlight-held", itemId })) as
      | Reply<boolean>
      | undefined;
    return reply?.ok === true && reply.value;
  } catch (error) {
    await fail(tabId, "highlight", error);
    return false;
  }
}

const CAPTURE_MENU = "library-capture-image";
const HIGHLIGHT_MENU = "library-highlight";
/** The command of the manifest that highlights the selection from the keyboard. */
const HIGHLIGHT_COMMAND = "highlight-selection";
/** The toolbar button's own menu: the connect page, where a connected extension disconnects (#240). */
const CONNECTION_MENU = "library-connection";

function menuClicked(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): void {
  if (info.menuItemId === CAPTURE_MENU && tab && info.srcUrl) void captureImage(tab, info.srcUrl);
  if (info.menuItemId === HIGHLIGHT_MENU && tab) void highlightSelection(tab);
  if (info.menuItemId === CONNECTION_MENU) void openConnectPage();
}

chrome.contextMenus?.onClicked.addListener(menuClicked);

chrome.commands?.onCommand.addListener((command, tab) => {
  if (command === HIGHLIGHT_COMMAND && tab) void highlightSelection(tab);
});

async function pageHighlights(url: string): Promise<PageHighlights | null> {
  const itemId = await lookup(url);
  if (!itemId) return null;
  const { highlights, notes } = await api.highlights(itemId);
  return { itemId, highlights, notes };
}

/** The extension's own page where the owner connects it to their library (decision 507). */
async function openConnectPage(): Promise<null> {
  await chrome.tabs.create({ url: chrome.runtime.getURL("connect.html") });
  return null;
}

const CONNECT_PAGE = chrome.runtime.getURL("connect.html");

/**
 * Whether a message came from the extension's own Connect page. A content script runs in a web
 * page's process, so what it sends is trusted with a page's business and never with the
 * connection (decision 1472).
 */
const fromConnectPage = (sender: chrome.runtime.MessageSender): boolean =>
  sender.id === chrome.runtime.id && sender.url?.split(/[?#]/)[0] === CONNECT_PAGE;

async function connection(): Promise<Connection> {
  const connected = (await sessionToken()) !== null;
  if (!connected) return { connected, name: null, waiting: null };
  const name = await api.me().then(
    (me) => me.name,
    () => null,
  );
  // Asking may have shown that the API no longer knows the session.
  const still = (await sessionToken()) !== null;
  return { connected: still, name, waiting: still ? ((await waitingPage())?.title ?? null) : null };
}

async function handle(request: Request): Promise<unknown> {
  switch (request.type) {
    case "page-highlights":
      return pageHighlights(request.url);
    case "create-highlight":
      return api.createHighlight(request.itemId, request);
    case "create-collection":
      return api.createCollection(request.name);
    case "set-collections":
      return api.setItemCollections(request.itemId, request.collectionIds);
    case "move":
      return api.move(request.itemId, request.shelf);
    case "add-note":
      return api.addNote(request.target, request.targetId, request.body);
    case "edit-note":
      return api.editNote(request.noteId, request.body);
    case "connect":
      return openConnectPage();
    case "connection":
      return connection();
    case "save-waiting":
      return saveWaiting();
    case "disconnect":
      await forgetWaiting();
      return api.disconnect();
    case "redeem":
      await api.connect(request.code);
      // Another account may have been connected before: its pages are not this one's.
      await forgetPages();
      // The pages saved before, so a saved page is known from the first click.
      sync().catch(() => {});
      return null;
  }
}

chrome.runtime.onMessage.addListener((request: Request, sender, respond) => {
  if (CONNECT_ONLY.includes(request.type) && !fromConnectPage(sender)) {
    respond({ ok: false, error: NOT_DONE } satisfies Reply<unknown>);
    return false;
  }
  handle(request).then(
    (value) => respond({ ok: true, value } satisfies Reply<unknown>),
    (error: unknown) =>
      respond({
        ok: false,
        error: plain(error),
        ...(error instanceof ApiError ? { status: error.status } : {}),
      } satisfies Reply<unknown>),
  );
  return true; // the reply is sent asynchronously
});

chrome.action.onClicked.addListener((tab) => {
  void pressed(tab);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && SESSION_KEY in changes) void showConnection();
});

chrome.runtime.onInstalled.addListener((details) => {
  // A fresh install has no session yet: show where to connect, once.
  if (details.reason === "install") void openConnectPage();
  void showConnection();
  // A setting no page ever offered (#774).
  void chrome.storage.local.remove("dismissAfterMs");
  // An update keeps the menu item from before: made again, never twice (#268).
  chrome.contextMenus?.removeAll(() => {
    chrome.contextMenus.create({
      id: CAPTURE_MENU,
      title: "Capture image to Ink & Wit",
      contexts: ["image"],
    });
    chrome.contextMenus.create({
      id: HIGHLIGHT_MENU,
      title: "Highlight in Ink & Wit",
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: CONNECTION_MENU,
      title: "Connect or disconnect",
      contexts: ["action"],
    });
  });
  sync().catch(() => {});
});

// The button's title is not kept when the browser restarts.
chrome.runtime.onStartup.addListener(() => {
  void showConnection();
});

/** For tests, which cannot click the toolbar button: the same code path as a click. */
Object.assign(globalThis, {
  library: {
    saveTab,
    pressed,
    sync,
    captureImage,
    highlightSelection,
    readImageInPage,
    forgetSession,
    menuClicked,
  },
});
