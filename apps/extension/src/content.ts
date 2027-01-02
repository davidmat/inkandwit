/**
 * The content script. It is added to a page when the owner saves it or captures an image there
 * or presses the shortcut (activeTab, decision 506); it never runs on a page by itself. It captures the
 * page, shows the confirmation, draws the page's existing highlights, and turns selections into
 * new highlights.
 */
import type {
  Collection,
  Highlight,
  HighlightCreated,
  ItemType,
  Note,
  Shelf,
} from "@library/schema";
import { capturePage } from "./capture";
import { WEB_URL } from "./config";
import { NO_ANSWER, NOT, RELOAD } from "./failures";
import { findOnPage, paint, readPageText, selectorForRange } from "./live-text";
import type { Captured, Command, PageHighlights, PageRequest, Reply } from "./messages";
import { PageUi, SHELVES, selectionEnd } from "./ui";

// The script can be injected again into a page that already has it (see background.ts).
const marker = "__libraryExtension";
const scope = globalThis as unknown as Record<string, boolean>;
if (!scope[marker]) {
  scope[marker] = true;
  try {
    start();
  } catch (error) {
    // Not wedged: the next injection tries again (#268).
    scope[marker] = false;
    throw error;
  }
}

async function request<T>(message: PageRequest): Promise<T> {
  // Chrome's own words for a script that outlived its extension are not for a member (#772).
  const reply = (await chrome.runtime.sendMessage(message).catch(() => {
    throw new Error(RELOAD);
  })) as Reply<T> | undefined;
  if (!reply) throw new Error(NO_ANSWER);
  if (!reply.ok) throw Object.assign(new Error(reply.error), { status: reply.status });
  return reply.value;
}

/** Offered with a message that says the extension is not connected (decision 507). */
const connectAction = {
  label: "Connect",
  onClick: () => void request({ type: "connect" }).catch(() => {}),
};

/** How long a page saved a moment ago may take to be ready for a highlight, and how often to ask. */
const READY_WAIT_MS = 60_000;
const READY_RETRY_MS = 2000;

/** "Saved to Reading"; a video and a thread say what they are. */
function savedTitle(type: ItemType, shelf: Shelf | null): string {
  const place = shelf ? SHELVES[shelf] : "Ink & Wit";
  if (type === "video") return `Video saved to ${place}`;
  return type === "tweet" ? `Thread saved to ${place}` : `Saved to ${place}`;
}

function start(): void {
  const ui = new PageUi(document);
  let itemId: string | null = null;
  let highlights: Highlight[] = [];
  let notes: Note[] = [];

  const noteFor = (highlight: Highlight) =>
    notes.find((note) => note.targetType === "highlight" && note.targetId === highlight.id)?.body;

  /**
   * Finds every highlight on the page as it is now, draws those found and lists the rest. With no
   * item, what was drawn goes. Only text highlights are looked for: a capture (an image, a PDF
   * region, a video moment) has no passage on the page to find (#269).
   */
  const draw = () => {
    if (!itemId || !document.body) {
      paint([]);
      ui.showLost([]);
      return;
    }
    const page = readPageText(document.body, ui.host);
    const text = highlights.filter((h) => h.kind === "text");
    const { found, lost } = findOnPage(page, text);
    paint(found.map((entry) => entry.range));
    ui.showLost(lost.map((highlight) => ({ quote: highlight.quote, note: noteFor(highlight) })));
  };

  // Each load is numbered: only the latest one's answer is kept, so a load that began before a
  // save cannot put back the page's state from before it (#268).
  let loads = 0;
  // Redraws as a page settles, counted from each load.
  let redraw: ReturnType<typeof setTimeout> | undefined;
  let redraws = 0;
  /** The address the highlights were loaded for: a single-page app may change it (#269). */
  let loadedFor = location.href;
  const load = async () => {
    const mine = ++loads;
    loadedFor = location.href;
    redraws = 0;
    try {
      const result = await request<PageHighlights | null>({
        type: "page-highlights",
        url: location.href,
      });
      if (mine !== loads) return;
      itemId = result?.itemId ?? null;
      highlights = result?.highlights ?? [];
      notes = result?.notes ?? [];
      draw();
    } catch {
      // Signed out or offline: the page simply shows no highlights.
    }
  };

  /**
   * A single-page app moved to another address without loading a page (#269): what belonged to the
   * last one goes, and the new address's highlights are loaded, if it was saved.
   */
  const followAddress = () => {
    if (location.href === loadedFor) return;
    loadedFor = location.href;
    itemId = null;
    highlights = [];
    notes = [];
    ui.hideHighlightButton();
    draw();
    void load();
  };
  window.addEventListener("popstate", followAddress);
  (
    globalThis as { navigation?: { addEventListener(type: string, listener: () => void): void } }
  ).navigation?.addEventListener("navigatesuccess", followAddress);
  // Pages that render late or change as they are read: draw again when they settle. A document
  // with no body (an SVG or XML file, a page still loading) is watched from its root (#268).
  const watched = document.body ?? document.documentElement;
  if (watched)
    new MutationObserver((mutations) => {
      followAddress();
      if (!itemId || highlights.length === 0 || redraws > 20) return;
      if (mutations.every((mutation) => ui.contains(mutation.target))) return;
      clearTimeout(redraw);
      redraw = setTimeout(() => {
        redraws++;
        draw();
      }, 800);
    }).observe(watched, { childList: true, subtree: true, characterData: true });

  // Highlights made in the reader appear when the owner comes back to the page.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void load();
  });

  // Selecting text on a saved page offers the highlight button.
  document.addEventListener("mouseup", (event) => {
    if (ui.contains(event.target as Node)) return;
    // Where the pointer let go: the button appears there (decision 905).
    const x = event.clientX;
    setTimeout(() => {
      const selection = document.getSelection();
      if (!itemId || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        ui.hideHighlightButton();
        return;
      }
      const range = selection.getRangeAt(0);
      if (ui.contains(range.commonAncestorContainer)) return;
      ui.showHighlightButton(selectionEnd(selection, x), () => highlight(range));
    }, 0);
  });

  /** The selection kept for a highlight from the menu or the keyboard (#775). */
  let held: ReturnType<typeof selectorForRange> = null;

  const highlight = (range: Range) => {
    if (!document.body) return;
    const selector = selectorForRange(readPageText(document.body, ui.host), range);
    if (itemId && selector) void send(itemId, selector);
  };

  /** Makes a highlight of the page's item, and waits for an item that is still being read. */
  const send = async (
    target: string,
    selector: { quote: string; prefix: string; suffix: string },
  ): Promise<Highlight | null> => {
    const until = Date.now() + READY_WAIT_MS;
    for (let told = false; ; ) {
      try {
        const { highlight } = await request<HighlightCreated>({
          type: "create-highlight",
          itemId: target,
          ...selector,
        });
        // The page may have moved on to another address while it waited.
        if (itemId === target) {
          highlights = [...highlights, highlight];
          document.getSelection()?.removeAllRanges();
          draw();
        }
        return highlight;
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 409 && Date.now() < until) {
          if (!told) ui.showMessage("This page is still being read. The highlight follows.");
          told = true;
          await new Promise((resolve) => setTimeout(resolve, READY_RETRY_MS));
          continue;
        }
        const reason =
          status === 409
            ? "This page is still being read. Try again in a moment."
            : status === 422
              ? "That passage is not in the saved copy of this page."
              : (error as Error).message;
        ui.showMessage(`${NOT.highlight} ${reason}`, {
          failed: true,
          ...(status === 401 ? { action: connectAction } : {}),
        });
        return null;
      }
    }
  };

  /**
   * Keeps a card's note: the first one is added, later edits change it rather than add another
   * (#268). Each card writes its own, and its saves run one after another, so an edit made while
   * the first is on its way changes that note.
   */
  const noteOn = (target: "item" | "highlight", targetId: string) => {
    let noteId: string | null = null;
    let saves: Promise<unknown> = Promise.resolve();
    return (body: string) => {
      const save = saves.then(async () => {
        noteId = noteId
          ? (await request<Note>({ type: "edit-note", noteId, body })).id
          : (await request<Note>({ type: "add-note", target, targetId, body })).id;
      });
      saves = save.catch(() => {});
      return save;
    };
  };

  const openHref = (id: string) => `${WEB_URL}/items/${encodeURIComponent(id)}`;
  const done = (respond: (reply: Reply<undefined>) => void) =>
    // Answered at once: a command left without an answer reads as undelivered (#268).
    respond({ ok: true, value: undefined });

  chrome.runtime.onMessage.addListener((command: Command, _sender, respond) => {
    switch (command.type) {
      case "saving":
        ui.showWorking("Saving…");
        done(respond);
        return false;
      case "capture":
        // A thread on X is scrolled through to be read, which the card says (#778).
        capturePage(ui.host, () => ui.showWorking("Reading the thread…"))
          .then((html) => {
            respond({ ok: true, value: { html } } satisfies Reply<Captured>);
          })
          .catch((error: Error) =>
            respond({ ok: false, error: error.message } satisfies Reply<Captured>),
          )
          .finally(() => ui.stillWorking("Saving…"));
        return true;
      case "saved": {
        itemId = command.itemId;
        const saved = command.itemId;
        const { kept, shelf, byAddress } = command;
        ui.showCard({
          itemId: saved,
          title: kept ? "Already in your library" : savedTitle(command.itemType, shelf),
          line: kept
            ? shelf &&
              (shelf === "stacks" ? "It is in the Archive." : `It is in ${SHELVES[shelf]}.`)
            : byAddress === "too-large"
              ? "Saved by its address. This page was too large to send as you see it."
              : byAddress === "unread"
                ? "Saved by its address. This page could not be read as you see it."
                : null,
          // A page kept before is where its member put it: only a new one is offered a move.
          ...(!kept && shelf
            ? {
                shelf: {
                  on: shelf,
                  title: (to: Shelf) => savedTitle(command.itemType, to),
                  move: (to: Shelf) => request<void>({ type: "move", itemId: saved, shelf: to }),
                },
              }
            : {}),
          openHref: openHref(saved),
          onNote: noteOn("item", saved),
        });
        void load();
        done(respond);
        return false;
      }
      case "collections": {
        const { itemId: filed } = command;
        ui.addCollections(filed, {
          collections: command.collections,
          suggested: command.suggested,
          selected: command.collectionIds,
          onCollections: async (collectionIds) => {
            await request({ type: "set-collections", itemId: filed, collectionIds });
          },
          onCreateCollection: (name) => request<Collection>({ type: "create-collection", name }),
        });
        done(respond);
        return false;
      }
      case "focus-card":
        respond({ ok: true, value: ui.focusCard(command.connected) } satisfies Reply<boolean>);
        return false;
      case "hold-selection": {
        const selection = document.getSelection();
        held =
          document.body && selection && !selection.isCollapsed && selection.rangeCount > 0
            ? selectorForRange(readPageText(document.body, ui.host), selection.getRangeAt(0))
            : null;
        ui.hideHighlightButton();
        respond({ ok: true, value: held !== null } satisfies Reply<boolean>);
        return false;
      }
      case "highlight-held": {
        const selector = held;
        held = null;
        if (!selector) {
          respond({ ok: true, value: false } satisfies Reply<boolean>);
          return false;
        }
        const target = command.itemId;
        void (async () => {
          // The page's other highlights first, so that this one joins them.
          await load();
          itemId = target;
          const made = await send(target, selector);
          // A card its member is writing in stays; the highlight is on the page to see.
          if (made && ui.busy()) ui.showMessage("Highlighted.");
          else if (made)
            ui.showCard({
              itemId: target,
              title: "Highlighted",
              openHref: openHref(target),
              onNote: noteOn("highlight", made.id),
            });
          respond({ ok: true, value: made !== null } satisfies Reply<boolean>);
        })();
        return true;
      }
      case "image-alt": {
        const image = Array.from(document.images).find(
          (img) => img.currentSrc === command.src || img.src === command.src,
        );
        respond({ ok: true, value: image?.alt ?? "" } satisfies Reply<string>);
        return false;
      }
      case "captured":
        ui.showMessage(command.message);
        void load();
        done(respond);
        return false;
      case "told":
        ui.showMessage(command.message);
        done(respond);
        return false;
      case "failed":
        ui.showMessage(command.message, {
          failed: true,
          ...(command.connect ? { action: connectAction } : {}),
        });
        done(respond);
        return false;
      case "refresh-highlights":
        void load();
        done(respond);
        return false;
    }
  });

  void load();
}
