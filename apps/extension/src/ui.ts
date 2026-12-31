/**
 * The extension's interface on the page, in a shadow root so the page's styles cannot reach it:
 * the save confirmation, the highlight button and the list of highlights not found on the page.
 */
import type { Collection } from "@library/schema";
import { OPEN_SHADOW } from "./config";
import { unbroken } from "./name";

/** The Riso look (decision 194, docs/design/riso-tokens.json), light and dark with the system. */
const STYLE = `
:host {
  all: initial;
  --paper: #fafafa; --raised: #ffffff; --ink: #141414; --muted: #6b6b6b; --line: #141414; --control: #858585;
  --pink: #ff7fb6; --on-pink: #141414; --action: #2f5ae0; --on-action: #ffffff;
  --success: #1d7a55; --danger: #c4271f; --focus: #d6337a;
}
@media (prefers-color-scheme: dark) {
  :host {
    --paper: #121212; --raised: #1c1c1c; --ink: #f2f2f2; --muted: #a6a6a6; --line: #f2f2f2; --control: #808080;
    --on-pink: #141414; --action: #8fa2ff; --on-action: #141414;
    --success: #6fdcab; --danger: #ff8a7a; --focus: #ff9cc8;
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
.chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
button.chip {
  border: 2px solid var(--control); background: var(--raised); color: var(--ink); border-radius: 999px;
  padding: 3px 10px; font-size: 13px; font-weight: 600; cursor: pointer; max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
button.chip small { color: var(--muted); font-size: inherit; font-weight: 500; }
/* What is chosen is filled with the ink, as everywhere in Ink & Wit (decision 794). */
button.chip[aria-pressed="true"] { background: var(--action); border-color: var(--action); color: var(--on-action); }
/* A field has a solid line: a dash means that something is not here (decision 793). */
input.collection {
  border: 2px solid var(--control); border-radius: 999px; padding: 3px 10px; font-size: 13px; width: 130px;
  background: var(--raised); color: var(--ink);
}
input.collection.find { width: 200px; }
input.collection::placeholder { color: var(--muted); opacity: 1; }
button.new {
  border: 2px solid var(--control); background: var(--raised); color: var(--ink); border-radius: 999px;
  padding: 3px 10px; font-size: 13px; font-weight: 600; cursor: pointer; max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.set { display: contents; }
.count { flex-basis: 100%; font-size: 12px; font-weight: 500; color: var(--muted); }
.count:empty { display: none; }
textarea {
  width: 100%; min-height: 54px; resize: vertical; border: 2px solid var(--control); border-radius: 10px;
  padding: 6px 8px; font-size: 13px; color: var(--ink); background: var(--raised);
}
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
textarea::placeholder { color: var(--muted); opacity: 1; }
.status { font-size: 12px; font-weight: 500; color: var(--muted); margin-top: 4px; min-height: 1em; }
.foot { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.foot a { font-size: 12px; font-weight: 700; white-space: nowrap; }
a { color: var(--ink); }
button.action {
  border: 2px solid var(--pink); background: var(--pink); color: var(--on-pink); border-radius: 999px;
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
.lost .note { font-size: 12px; font-weight: 500; color: var(--muted); }
.close { float: right; border: none; background: none; font-size: 16px; cursor: pointer; color: var(--muted); }
`;

export const UI_TAG = "library-extension-ui";

/** Room kept between the Highlight button, the line it is beside and the window's edge. */
const GAP = 8;

/** A line of a selection, in the window's coordinates, and where along it the pointer let go. */
export interface Line {
  top: number;
  bottom: number;
  x: number;
}

/** Where a selection is: its first and last lines, and the one the pointer let go on. */
export interface SelectionEnd {
  first: Line;
  last: Line;
  /** The free side at the pointer: under the last line, or over the first. */
  side: "below" | "above";
}

/**
 * Where a button of this size goes for a selection, in the window's coordinates: at the pointer,
 * under the selection's last line or over its first, on the side the pointer let go on while it
 * fits there and else on the other, so it lies on none of the selected words while there is room
 * on either side; and never outside the window. The web reader's panel for a selection is placed
 * the same way, under it or else over it (`place` in apps/web/src/Popover.tsx).
 */
export function place(
  { first, last, side }: SelectionEnd,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { top: number; left: number } {
  const under = last.bottom + GAP;
  const over = first.top - size.height - GAP;
  const fitsUnder = under + size.height <= viewport.height - GAP;
  const fitsOver = over >= GAP;
  const below = side === "below" ? fitsUnder || !fitsOver : fitsUnder && !fitsOver;
  const x = (below ? last : first).x;
  return {
    // A selection taller than the window: keep the button in sight.
    top: Math.max(GAP, Math.min(below ? under : over, viewport.height - size.height - GAP)),
    left: Math.max(GAP, Math.min(x - size.width / 2, viewport.width - size.width - GAP)),
  };
}

/**
 * Whether a selection that holds something was made towards the start of the text. A range whose
 * end is set before its start collapses onto that end.
 */
function backward({ anchorNode, anchorOffset, focusNode, focusOffset }: Selection): boolean {
  const span = anchorNode?.ownerDocument?.createRange();
  if (!span || !anchorNode || !focusNode) return false;
  span.setStart(anchorNode, anchorOffset);
  span.setEnd(focusNode, focusOffset);
  return span.collapsed;
}

/**
 * Where a selection ended, for the pointer that let go at `x`. Made forward, it ended on its last
 * line and the button goes under it; made backward, on its first, and the button goes over it. A
 * box with no size is left out: a selection that ends at the start of the next block has an empty
 * one there.
 */
export function selectionEnd(selection: Selection, x: number): SelectionEnd {
  const range = selection.getRangeAt(0);
  const boxes = Array.from(range.getClientRects()).filter((box) => box.width > 0 && box.height > 0);
  const whole = range.getBoundingClientRect();
  const line = (box: DOMRect): Line => ({
    top: box.top,
    bottom: box.bottom,
    x: Math.max(box.left, Math.min(x, box.right)),
  });
  return {
    first: line(boxes[0] ?? whole),
    last: line(boxes[boxes.length - 1] ?? whole),
    side: backward(selection) ? "above" : "below",
  };
}

/**
 * With this many Collections or fewer, each is a chip on the save card. With more, only the page's
 * own and the suggested ones are, and the field finds the rest by name (decision 835).
 */
export const COLLECTIONS_SHOWN = 8;
/** How many of the Collections that match what was typed are shown. */
const MATCHES_SHOWN = 8;
/** With many Collections, how many of those used most recently keep a chip on the card. */
const RECENT_SHOWN = 3;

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
    // Suggested ones first, then as the API lists them; a Collection made here goes last.
    const all = [
      ...suggested.flatMap((id) => options.collections.filter((c) => c.id === id)),
      ...options.collections.filter((c) => !suggested.includes(c.id)),
    ];
    // Few Collections are each a chip. Many are found by name (decision 835, as in the reader's
    // details): the card then shows the page's own, the suggested ones, the three used most
    // recently, which the API lists first, and those pressed here. All of it is chosen once, when
    // the card opens, so a press or a ninth Collection made here does not redraw the card.
    const few = all.length <= COLLECTIONS_SHOWN;
    const recent = few
      ? []
      : all
          .filter((c) => !suggested.includes(c.id) && !selected.has(c.id))
          .slice(0, RECENT_SHOWN)
          .map((c) => c.id);
    const touched = new Set<string>(recent);
    // Changes go one after another, each with the whole choice, so the last one sent is the last
    // one kept.
    let saves: Promise<unknown> = Promise.resolve();
    const saveCollections = () => {
      const ids = [...selected];
      const save = saves.then(() => options.onCollections(ids));
      saves = save.catch(() => {});
      return save;
    };
    const made = new Map<string, { button: HTMLButtonElement; show: () => void }>();
    const chip = (collection: Collection) => {
      const drawn = made.get(collection.id);
      if (drawn) return drawn;
      const isSuggested = suggested.includes(collection.id);
      const button = this.el(
        "button",
        { className: isSuggested ? "chip suggested" : "chip", type: "button" },
        collection.name,
      );
      // Said in words, as in the reader's details: a dashed chip would read as not there.
      const mark = isSuggested ? this.el("small", {}, " · suggested") : null;
      const show = () => {
        button.setAttribute("aria-pressed", String(selected.has(collection.id)));
        // Chosen, it is the member's own and no longer a suggestion.
        if (mark && selected.has(collection.id)) mark.remove();
        else if (mark) button.append(mark);
      };
      show();
      button.addEventListener("click", (event) => {
        if (!event.isTrusted) return;
        if (selected.has(collection.id)) selected.delete(collection.id);
        else selected.add(collection.id);
        touched.add(collection.id);
        show();
        report(saveCollections(), "Collections saved.");
      });
      const entry = { button, show };
      made.set(collection.id, entry);
      return entry;
    };
    const label = few ? "New Collection" : "Find or name a Collection";
    const field = this.el("input", {
      className: few ? "collection" : "collection find",
      placeholder: label,
      type: "text",
    });
    field.setAttribute("aria-label", label);
    // The chips themselves, laid out as the row's own children.
    const set = this.el("span", { className: "set" });
    const create = this.el("button", { className: "new", type: "button", hidden: true });
    const count = this.el("div", { className: "count" });
    count.setAttribute("aria-live", "polite");
    const named = (typed: string) => all.find((c) => c.name.toLowerCase() === typed.toLowerCase());
    const draw = () => {
      const typed = field.value.trim();
      // Eight chips or fewer are all in sight, so typing a new name there moves nothing.
      const wanted = few ? "" : typed.toLowerCase();
      const matching = wanted
        ? all.filter((c) => c.name.toLowerCase().includes(wanted))
        : few
          ? all
          : all.filter((c) => selected.has(c.id) || suggested.includes(c.id) || touched.has(c.id));
      const shown = wanted ? matching.slice(0, MATCHES_SHOWN) : matching;
      const more = (wanted ? matching.length : all.length) - shown.length;
      create.hidden = !typed || named(typed) !== undefined;
      create.textContent = `New Collection “${typed}”`;
      const said = wanted
        ? more > 0
          ? `${more} more match. Keep typing to find one.`
          : matching.length === 0
            ? "No Collection has that name yet."
            : ""
        : more > 0
          ? `${more} more. Type a name to find one.`
          : "";
      if (count.textContent !== said) count.textContent = said;
      // A chip that stays is left where it is, so one that holds the focus keeps it.
      for (const [id, { button }] of made) if (!shown.some((c) => c.id === id)) button.remove();
      let at: ChildNode | null = set.firstChild;
      for (const collection of shown) {
        const { button } = chip(collection);
        if (at === button) at = at.nextSibling;
        else set.insertBefore(button, at);
      }
    };
    /** Enter, or the button: the Collection of that name takes the page, or a new one is made. */
    const add = () => {
      const typed = field.value.trim();
      if (!typed) return;
      const existing = named(typed);
      field.value = "";
      draw();
      // The API answers with the Collection of that name when there is one, in any letter case.
      const taken = (existing ? Promise.resolve(existing) : options.onCreateCollection(typed)).then(
        (collection) => {
          if (!all.some((c) => c.id === collection.id)) all.push(collection);
          selected.add(collection.id);
          touched.add(collection.id);
          draw();
          chip(collection).show();
          return saveCollections();
        },
      );
      report(taken, "Collections saved.");
      // A name that could not be saved is not lost: it is back in the field, to try again.
      taken.catch(() => {
        if (field.value) return;
        field.value = typed;
        draw();
      });
    };
    field.addEventListener("input", draw);
    field.addEventListener("keydown", (event) => {
      if (!event.isTrusted) return;
      if (event.key === "Enter") {
        event.preventDefault();
        add();
      } else if (event.key === "Escape" && field.value) {
        // Esc empties the field first, as in the reader's details.
        field.value = "";
        draw();
      }
    });
    create.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      add();
      field.focus();
    });
    // With few, the chips come first and the field names one more. With many, the field comes
    // first and what it finds is listed under it, so it stays where it is while it is typed in.
    if (few) chips.append(set, field, create, count);
    else chips.append(field, set, create, count);
    draw();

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
        unbroken(options.title),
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
                unbroken("Open in Ink & Wit"),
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
    const card = this.el("section", { className: "card message" }, unbroken(text));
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

  /**
   * The button that turns the current selection into a highlight, where the selection ended, in
   * the window's coordinates.
   */
  showHighlightButton(end: SelectionEnd, onClick: () => void): void {
    this.mount();
    this.hideHighlightButton();
    const button = this.el("button", { className: "highlight", type: "button" }, "Highlight");
    // Keep the selection: a mousedown on the button would otherwise clear it.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      this.hideHighlightButton();
      onClick();
    });
    // Measured before it is shown, then placed: it is in the page, so it moves with the text.
    button.style.visibility = "hidden";
    this.root.append(button);
    const doc = this.host.ownerDocument;
    const view = doc.defaultView;
    const size = button.getBoundingClientRect();
    const at = place(end, size, {
      width: doc.documentElement.clientWidth || view?.innerWidth || 0,
      height: view?.innerHeight ?? 0,
    });
    button.style.top = `${at.top + (view?.scrollY ?? 0)}px`;
    button.style.left = `${at.left + (view?.scrollX ?? 0)}px`;
    button.style.visibility = "";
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
