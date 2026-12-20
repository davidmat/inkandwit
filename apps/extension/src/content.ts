/**
 * The content script. It is added to a page when the owner saves it or captures an image there
 * or presses the shortcut (activeTab, decision 506); it never runs on a page by itself. It captures the
 * page, shows the confirmation, draws the page's existing highlights, and turns selections into
 * new highlights.
 */
import type { Collection, Highlight, HighlightCreated, Note } from "@library/schema";
import { capturePage } from "./capture";
import { WEB_URL } from "./config";
import { findOnPage, paint, readPageText, selectorForRange } from "./live-text";
import type { Command, PageHighlights, Reply, Request } from "./messages";
import { PageUi, selectionEnd } from "./ui";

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

async function request<T>(message: Request): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(message)) as Reply<T> | undefined;
  if (!reply) throw new Error("no reply from the extension");
  if (!reply.ok) throw Object.assign(new Error(reply.error), { status: reply.status });
  return reply.value;
}

/** Offered with a message that says the extension is not connected (decision 507). */
const connectAction = {
  label: "Connect",
  onClick: () => void request({ type: "connect" }).catch(() => {}),
};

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
      ui.showHighlightButton(selectionEnd(selection, x), () => void highlight(range));
    }, 0);
  });

  const highlight = async (range: Range) => {
    const current = itemId;
    if (!current || !document.body) return;
    const selector = selectorForRange(readPageText(document.body, ui.host), range);
    if (!selector) return;
    try {
      const created = await request<HighlightCreated>({
        type: "create-highlight",
        itemId: current,
        ...selector,
      });
      highlights = [...highlights, created.highlight];
      document.getSelection()?.removeAllRanges();
      draw();
    } catch (error) {
      const status = (error as { status?: number }).status;
      ui.showMessage(
        status === 409
          ? "This page is still being processed. Try again in a moment."
          : status === 422
            ? "That passage is not in the saved copy of this page."
            : `Could not highlight: ${(error as Error).message}`,
      );
    }
  };

  chrome.runtime.onMessage.addListener((command: Command, _sender, respond) => {
    switch (command.type) {
      case "capture":
        capturePage(ui.host).then(
          (html) =>
            respond(
              html
                ? ({ ok: true, value: html } satisfies Reply<string>)
                : // Too large to send: the server fetches the page by its address.
                  ({ ok: false, error: "the page is too large to send" } satisfies Reply<string>),
            ),
          (error: Error) => respond({ ok: false, error: error.message } satisfies Reply<string>),
        );
        return true;
      case "saved": {
        itemId = command.itemId;
        const saved = command.itemId;
        // Each card writes its own note (#268): a page saved again starts a new one. Its saves run
        // one after another, so an edit made while the first is on its way changes that note.
        let noteId: string | null = null;
        let noteSaves: Promise<unknown> = Promise.resolve();
        ui.showConfirmation({
          title:
            command.itemType === "video"
              ? "Video saved to Ink & Wit"
              : command.itemType === "tweet"
                ? "Thread saved to Ink & Wit"
                : "Saved to Ink & Wit",
          collections: command.collections,
          suggested: command.suggested ?? [],
          selected: command.collectionIds,
          dismissAfterMs: command.dismissAfterMs,
          openHref: `${WEB_URL}/items/${encodeURIComponent(saved)}`,
          onCollections: async (collectionIds) => {
            await request({ type: "set-collections", itemId: saved, collectionIds });
          },
          onCreateCollection: (name) => request<Collection>({ type: "create-collection", name }),
          // The first note is added; later edits change it rather than add another (#268).
          onNote: (body) => {
            const save = noteSaves.then(async () => {
              noteId = noteId
                ? (await request<Note>({ type: "edit-note", noteId, body })).id
                : (await request<Note>({ type: "add-note", itemId: saved, body })).id;
            });
            noteSaves = save.catch(() => {});
            return save;
          },
        });
        void load();
        // Answered at once: a command left without an answer reads as undelivered (#268).
        respond({ ok: true, value: undefined } satisfies Reply<undefined>);
        return false;
      }
      case "image-alt": {
        const image = Array.from(document.images).find(
          (img) => img.currentSrc === command.src || img.src === command.src,
        );
        respond({ ok: true, value: image?.alt ?? "" } satisfies Reply<string>);
        return false;
      }
      case "captured":
        ui.showMessage(command.message, command.connect ? connectAction : undefined);
        if (command.ok) void load();
        respond({ ok: true, value: undefined } satisfies Reply<undefined>);
        return false;
      case "save-failed":
        ui.showMessage(command.reason, command.connect ? connectAction : undefined);
        respond({ ok: true, value: undefined } satisfies Reply<undefined>);
        return false;
      case "refresh-highlights":
        void load();
        respond({ ok: true, value: undefined } satisfies Reply<undefined>);
        return false;
    }
  });

  void load();
}
