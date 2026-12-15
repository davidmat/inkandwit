/**
 * The extension's interface on the page, in a shadow root so the page's styles cannot reach it:
 * the save confirmation, the highlight button and the list of highlights not found on the page.
 */
import type { Collection } from "@library/schema";
import { OPEN_SHADOW } from "./config";

/** The Riso look (decision 194, docs/design/riso-tokens.json), light and dark with the system. */
const STYLE = `
:host {
  all: initial;
  --paper: #f7f3ea; --raised: #ffffff; --ink: #1f3fb0; --muted: #3a55b8; --line: #1f3fb0;
  --pink: #ff7fb6; --on-pink: #10163a; --success: #1d7a55; --danger: #c4271f; --focus: #d6337a;
}
@media (prefers-color-scheme: dark) {
  :host {
    --paper: #10163a; --raised: #18205a; --ink: #f7f3ea; --muted: #c9c6e8; --line: #8fa2ff;
    --on-pink: #10163a; --success: #6fdcab; --danger: #ff8a7a; --focus: #ff9cc8;
  }
}
* { box-sizing: border-box; font-family: "Bricolage Grotesque", system-ui, -apple-system, "Segoe UI", sans-serif; }
.card {
  position: fixed; top: 16px; right: 16px; z-index: 2147483647; width: 320px;
  background: var(--paper); color: var(--ink); border: 2px solid var(--line); border-radius: 14px;
  box-shadow: 3px 3px 0 var(--line); padding: 12px 14px; font-size: 14px; line-height: 1.4;
  transition: opacity 160ms ease, transform 160ms ease;
}
.card.leaving { opacity: 0; transform: translateY(-6px); }
.title { font-weight: 700; display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
.title .tick { color: var(--success); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
button.chip {
  border: 2px solid var(--line); background: var(--raised); color: var(--ink); border-radius: 999px;
  padding: 3px 10px; font-size: 13px; font-weight: 600; cursor: pointer;
}
button.chip.suggested { border-style: dashed; }
button.chip[aria-pressed="true"] { background: var(--pink); border-color: var(--line); color: var(--on-pink); }
input.new-collection {
  border: 2px dashed var(--line); border-radius: 999px; padding: 3px 10px; font-size: 13px; width: 130px;
  background: transparent; color: var(--ink);
}
textarea {
  width: 100%; min-height: 54px; resize: vertical; border: 2px solid var(--line); border-radius: 10px;
  padding: 6px 8px; font-size: 13px; color: var(--ink); background: var(--raised);
}
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.status { font-size: 12px; color: var(--muted); margin-top: 4px; min-height: 1em; }
.foot { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.foot a { font-size: 12px; font-weight: 700; white-space: nowrap; }
a { color: var(--ink); }
button.action {
  border: 2px solid var(--line); background: var(--pink); color: var(--on-pink); border-radius: 999px;
  padding: 3px 12px; margin-left: 4px; font-size: 13px; font-weight: 600; cursor: pointer;
}
button.highlight {
  position: absolute; z-index: 2147483647; border: 2px solid var(--line); border-radius: 999px; padding: 5px 12px;
  background: var(--pink); color: var(--on-pink); font-size: 13px; font-weight: 600; cursor: pointer;
  box-shadow: 3px 3px 0 var(--line);
}
.lost { position: fixed; bottom: 16px; right: 16px; top: auto; }
.lost ul { margin: 6px 0 0; padding-left: 18px; max-height: 40vh; overflow: auto; }
.lost li { margin-bottom: 6px; }
.lost blockquote { margin: 0; font-style: italic; font-family: Spectral, Georgia, serif; }
.lost .note { font-size: 12px; color: var(--muted); }
.close { float: right; border: none; background: none; font-size: 16px; cursor: pointer; color: var(--muted); }
`;

export const UI_TAG = "library-extension-ui";

export class PageUi {
  readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private confirmation: HTMLElement | null = null;
  private confirmationTimer: ReturnType<typeof setTimeout> | undefined;
  private highlightButton: HTMLButtonElement | null = null;
  private lostPanel: HTMLElement | null = null;

  constructor(document: Document) {
    this.host = document.createElement(UI_TAG);
    // Closed, so the page's own scripts cannot read the owner's Collections, notes and lost
    // highlights here; every action also needs a real click or key press (#247). Test builds keep
    // it open, because Playwright reaches only into open shadow roots.
    this.root = this.host.attachShadow({ mode: OPEN_SHADOW ? "open" : "closed" });
    // Typing in the card does not bubble out to the page's own listeners (decision 703).
    for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input"])
      this.root.addEventListener(type, (event) => event.stopPropagation());
    const style = document.createElement("style");
    style.textContent = STYLE;
    this.root.append(style);
  }

  private mount(): void {
    if (!this.host.isConnected) this.host.ownerDocument.documentElement.append(this.host);
  }

  private el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Partial<HTMLElementTagNameMap[K]> = {},
    ...children: (Node | string)[]
  ): HTMLElementTagNameMap[K] {
    const node = Object.assign(this.host.ownerDocument.createElement(tag), props);
    node.append(...children);
    return node;
  }

  /**
   * The post-save confirmation: optional Collection chips and a note, then it goes away by itself
   * (decision 13). Touching it keeps it open; leaving it lets it go.
   */
  showConfirmation(options: {
    title: string;
    collections: Collection[];
    /** Shown first and marked, but not selected: the owner decides (decision 200). */
    suggested?: string[];
    selected: string[];
    dismissAfterMs: number;
    onCollections: (ids: string[]) => Promise<void>;
    onCreateCollection: (name: string) => Promise<Collection>;
    onNote: (body: string) => Promise<void>;
    /** The item in the web app, linked as "Open in Ink & Wit". */
    openHref?: string;
  }): void {
    this.mount();
    this.confirmation?.remove();
    // The card it replaces no longer goes away by itself (#268).
    clearTimeout(this.confirmationTimer);
    const selected = new Set(options.selected);
    const status = this.el("div", { className: "status" });
    const chips = this.el("div", { className: "chips", role: "group" });
    chips.setAttribute("aria-label", "Collections");
    const report = (promise: Promise<unknown>, done: string) => {
      status.textContent = "Saving…";
      promise.then(
        () => {
          status.textContent = done;
        },
        (error: Error) => {
          status.textContent = `Could not save: ${error.message}`;
        },
      );
    };
    const suggested = options.suggested ?? [];
    const chip = (collection: Collection) => {
      const isSuggested = suggested.includes(collection.id);
      const button = this.el(
        "button",
        { className: isSuggested ? "chip suggested" : "chip", type: "button" },
        collection.name,
      );
      if (isSuggested) button.title = "Suggested";
      button.setAttribute("aria-pressed", String(selected.has(collection.id)));
      button.addEventListener("click", (event) => {
        if (!event.isTrusted) return;
        if (selected.has(collection.id)) selected.delete(collection.id);
        else selected.add(collection.id);
        button.setAttribute("aria-pressed", String(selected.has(collection.id)));
        report(options.onCollections([...selected]), "Collections saved.");
      });
      return button;
    };
    const ordered = [
      ...suggested.flatMap((id) => options.collections.filter((c) => c.id === id)),
      ...options.collections.filter((c) => !suggested.includes(c.id)),
    ];
    for (const collection of ordered.slice(0, 8)) chips.append(chip(collection));
    const create = this.el("input", {
      className: "new-collection",
      placeholder: "+ New Collection",
      type: "text",
    });
    create.setAttribute("aria-label", "New Collection");
    create.addEventListener("keydown", (event) => {
      if (!event.isTrusted || event.key !== "Enter" || !create.value.trim()) return;
      event.preventDefault();
      const name = create.value.trim();
      create.value = "";
      report(
        options.onCreateCollection(name).then((collection) => {
          selected.add(collection.id);
          chips.insertBefore(chip(collection), create);
          return options.onCollections([...selected]);
        }),
        "Collections saved.",
      );
    });
    chips.append(create);

    const note = this.el("textarea", { placeholder: "Add a note" });
    note.setAttribute("aria-label", "Note");
    // The last body sent (or being sent), and the last the API took. A body equal to the last one
    // sent is not sent again; a failed save goes back to what was taken, so it can be tried again
    // (#268). Comparing with the last sent, not the last taken, keeps A, B, A from ending at B.
    let noteSaved = "";
    let noteLatest = "";
    const saveNote = () => {
      const body = note.value.trim();
      if (!body || body === noteLatest) return;
      noteLatest = body;
      const saving = options.onNote(body).then(
        () => {
          noteSaved = body;
        },
        (error) => {
          if (noteLatest === body) noteLatest = noteSaved;
          throw error;
        },
      );
      report(saving, "Note saved.");
    };
    note.addEventListener("blur", (event) => {
      if (event.isTrusted) saveNote();
    });
    note.addEventListener("keydown", (event) => {
      if (event.isTrusted && event.key === "Enter" && (event.metaKey || event.ctrlKey)) saveNote();
    });

    const card = this.el(
      "section",
      { className: "card confirmation" },
      this.el(
        "div",
        { className: "title" },
        this.el("span", { className: "tick" }, "✓"),
        options.title,
      ),
      chips,
      note,
      this.el(
        "div",
        { className: "foot" },
        status,
        ...(options.openHref
          ? [
              this.el(
                "a",
                { href: options.openHref, target: "_blank", rel: "noopener" },
                "Open in Ink & Wit",
              ),
            ]
          : []),
      ),
    );
    card.setAttribute("role", "status");
    this.root.append(card);
    this.confirmation = card;

    // Dismissal: a timer that stops while the pointer or focus is inside.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pointerInside = false;
    const dismiss = () => {
      if (pointerInside || card.contains(this.root.activeElement)) return;
      saveNote();
      card.classList.add("leaving");
      setTimeout(() => card.remove(), 200);
      if (this.confirmation === card) this.confirmation = null;
    };
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(dismiss, ms);
      this.confirmationTimer = timer;
    };
    card.addEventListener("pointerenter", () => {
      pointerInside = true;
      clearTimeout(timer);
    });
    card.addEventListener("pointerleave", () => {
      pointerInside = false;
      arm(Math.min(options.dismissAfterMs, 2500));
    });
    card.addEventListener("focusin", () => clearTimeout(timer));
    card.addEventListener("focusout", () => arm(Math.min(options.dismissAfterMs, 2500)));
    arm(options.dismissAfterMs);
  }

  /** A short message in the same place as the confirmation (a failed save, a sign-in link). */
  showMessage(text: string, action?: { label: string; onClick: () => void }, ms = 6000): void {
    this.mount();
    this.confirmation?.remove();
    const card = this.el("section", { className: "card message" }, text);
    card.setAttribute("role", "status");
    if (action) {
      const button = this.el("button", { className: "action", type: "button" }, action.label);
      button.addEventListener("click", (event) => {
        if (!event.isTrusted) return;
        card.remove();
        action.onClick();
      });
      card.append(" ", button);
    }
    this.root.append(card);
    this.confirmation = card;
    setTimeout(() => card.remove(), ms);
  }

  /** The button that turns the current selection into a highlight. */
  showHighlightButton(rect: DOMRect, onClick: () => void): void {
    this.mount();
    this.hideHighlightButton();
    const button = this.el("button", { className: "highlight", type: "button" }, "Highlight");
    const doc = this.host.ownerDocument;
    const view = doc.defaultView;
    button.style.top = `${rect.bottom + (view?.scrollY ?? 0) + 6}px`;
    button.style.left = `${Math.max(4, rect.left + (view?.scrollX ?? 0))}px`;
    // Keep the selection: a mousedown on the button would otherwise clear it.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      this.hideHighlightButton();
      onClick();
    });
    this.root.append(button);
    this.highlightButton = button;
  }

  hideHighlightButton(): void {
    this.highlightButton?.remove();
    this.highlightButton = null;
  }

  /** Lists the highlights that could not be found on the page as it is now. */
  showLost(lost: { quote: string; note?: string | undefined }[]): void {
    this.lostPanel?.remove();
    this.lostPanel = null;
    if (lost.length === 0) return;
    this.mount();
    const close = this.el("button", { className: "close", type: "button", title: "Close" }, "×");
    const list = this.el(
      "ul",
      {},
      ...lost.map((highlight) =>
        this.el(
          "li",
          {},
          this.el("blockquote", {}, highlight.quote),
          ...(highlight.note ? [this.el("div", { className: "note" }, highlight.note)] : []),
        ),
      ),
    );
    const count = lost.length === 1 ? "1 highlight is" : `${lost.length} highlights are`;
    const panel = this.el(
      "section",
      { className: "card lost" },
      close,
      this.el("div", { className: "title" }, `${count} no longer on this page`),
      this.el("div", { className: "status" }, "They are kept in your Library."),
      list,
    );
    panel.setAttribute("aria-label", "Highlights not found on this page");
    close.addEventListener("click", () => panel.remove());
    this.root.append(panel);
    this.lostPanel = panel;
  }

  contains(node: Node | null): boolean {
    return node !== null && (node === this.host || this.host.contains(node));
  }
}
