/**
 * The extension's interface on the page, in a shadow root so the page's styles cannot reach it:
 * the save confirmation, the highlight button and the list of highlights not found on the page.
 */
import type { Collection, Shelf } from "@library/schema";
import { OPEN_SHADOW } from "./config";
import { unbroken } from "./name";
import { inItsLanguage } from "./words";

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
    --on-pink: #141414; --action: #5b8dff; --on-action: #141414;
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
.card:focus { outline: none; }
.card:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.title { font-weight: 700; display: flex; align-items: flex-start; gap: 6px; margin-bottom: 8px; }
.title .words { flex: 1; }
.title .tick { color: var(--success); }
.saving { display: flex; align-items: center; gap: 8px; font-weight: 700; }
.saving::before {
  content: ""; width: 12px; height: 12px; border: 2px solid var(--control); border-top-color: var(--action);
  border-radius: 50%; animation: turn 900ms linear infinite;
}
@keyframes turn { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .saving::before { animation: none; } .card { transition: none; } }
.line { margin: 0 0 8px; font-size: 13px; }
.where { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.where .line { margin: 0; }
.where a { font-size: 12px; font-weight: 700; white-space: nowrap; margin-inline-start: auto; }
.chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.chips.collections { margin-top: 8px; }
button.chip, button.shelf {
  border: 2px solid var(--control); background: var(--raised); color: var(--ink); border-radius: 999px;
  padding: 3px 10px; font-size: 13px; font-weight: 600; cursor: pointer; max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
button.chip small { color: var(--muted); font-size: inherit; font-weight: 500; }
/* What is chosen is filled, as everywhere in Ink & Wit (decision 794). */
button.chip[aria-pressed="true"], button.shelf[aria-pressed="true"] { background: var(--action); border-color: var(--action); color: var(--on-action); }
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
.status { font-size: 12px; font-weight: 500; color: var(--muted); margin-top: 2px; min-height: 1.4em; }
/* Read out and not drawn: what a card says when it arrives. */
.said { position: fixed; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.message { display: flex; align-items: flex-start; gap: 6px; }
.message p { margin: 0; flex: 1; }
.message button.action { margin: 8px 0 0; }
a { color: var(--ink); }
button.action {
  border: 2px solid var(--pink); background: var(--pink); color: var(--on-pink); border-radius: 999px;
  padding: 3px 12px; font-size: 13px; font-weight: 600; cursor: pointer;
}
button.highlight {
  position: absolute; z-index: 2147483647; border: 2px solid var(--line); border-radius: 999px; padding: 5px 12px;
  background: var(--pink); color: var(--on-pink); font-size: 13px; font-weight: 600; cursor: pointer;
  box-shadow: 3px 3px 0 var(--line);
}
.lost { position: fixed; bottom: 16px; right: 16px; top: auto; }
.lost ul { margin: 6px 0 0; padding-inline-start: 18px; max-height: 40vh; overflow: auto; }
.lost li { margin-bottom: 6px; }
.lost blockquote { margin: 0; font-style: italic; font-family: Spectral, Georgia, serif; }
.lost .note { font-size: 12px; font-weight: 500; color: var(--muted); }
.close {
  flex: none; width: 24px; height: 24px; margin: -3px 0 0; margin-inline-end: -6px; padding: 0; border: none; border-radius: 6px;
  background: none; font-size: 18px; line-height: 1; cursor: pointer; color: var(--muted);
}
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

/** How long a card or a message that says something went well stays when nobody touches it. */
const STAYS_MS = 5000;
/** The same once the pointer or the keyboard has left it. */
const STAYS_AFTER_MS = 2500;

/** The shelves by the names the app gives them (docs/product-spec.md). */
export const SHELVES: Record<Shelf, string> = {
  reading: "Reading",
  reference: "Reference",
  done: "Read",
  stacks: "Archive",
};
/** The shelves the card offers for a page it has just saved, as the web app's Add does. */
const OFFERED: Shelf[] = ["reading", "reference"];

/** What is in the corner of the page: a card, or a message. There is one at a time. */
interface Shown {
  node: HTMLElement;
  /** `saving` and `message` make way for what follows; a `card` holds what its member is doing. */
  kind: "saving" | "card" | "message";
  /** The item the card is about. */
  itemId?: string;
  /** Whether it offers something to press, beside closing it. */
  action?: boolean;
  /** Saves what was typed, before the card goes. */
  leave?: () => void;
  /** Where the card says how something went. */
  status?: HTMLElement;
  timer?: ReturnType<typeof setTimeout> | undefined;
  pointerInside?: boolean;
}

export interface CollectionsOptions {
  collections: Collection[];
  /** Shown first and marked, but not selected: the owner decides (decision 200). */
  suggested?: string[];
  selected: string[];
  onCollections: (ids: string[]) => Promise<void>;
  onCreateCollection: (name: string) => Promise<Collection>;
}

export class PageUi {
  readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  /** The one live region for what arrives: the cards themselves are no live regions (#774). */
  private readonly said: HTMLElement;
  private shown: Shown | null = null;
  /** What had the page's focus before the card took it. */
  private cameFrom: HTMLElement | null = null;
  private highlightButton: HTMLButtonElement | null = null;
  private lostPanel: HTMLElement | null = null;

  constructor(document: Document) {
    this.host = document.createElement(UI_TAG);
    inItsLanguage(this.host);
    // Closed, so the page's own scripts cannot read the owner's Collections, notes and lost
    // highlights here; every action also needs a real click or key press (#247). Test builds keep
    // it open, because Playwright reaches only into open shadow roots.
    this.root = this.host.attachShadow({ mode: OPEN_SHADOW ? "open" : "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    this.said = this.el("div", { className: "said", role: "status" });
    this.root.append(style, this.said);
    // Escape closes what is shown, from inside it and from the page, where nothing else is done
    // with it: the page gets the key as well.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key === "Escape" && !event.defaultPrevented) this.close();
    };
    this.root.addEventListener("keydown", closeOnEscape as EventListener);
    document.addEventListener("keydown", closeOnEscape);
    // Typing in the card does not bubble out to the page's own listeners (decision 703).
    for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input"])
      this.root.addEventListener(type, (event) => event.stopPropagation());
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

  /** Reads a line out, once. After a moment, so a region that has just arrived is heard too. */
  private say(text: string): void {
    this.said.textContent = "";
    setTimeout(() => {
      this.said.textContent = unbroken(text);
    }, 50);
  }

  /** Puts a card in the corner, in place of the one that is there. */
  private show(shown: Shown): void {
    this.mount();
    const before = this.shown;
    if (before) {
      clearTimeout(before.timer);
      before.leave?.();
      before.node.remove();
    }
    this.shown = shown;
    this.root.append(shown.node);
  }

  /** Lets what is shown go: closed, left alone long enough, or used. */
  private close(shown = this.shown): void {
    if (!shown || this.shown !== shown) return;
    clearTimeout(shown.timer);
    shown.leave?.();
    // Asked before the card goes: the page gets the focus back that the card took from it.
    const hadFocus = shown.node.contains(this.root.activeElement);
    this.shown = null;
    shown.node.classList.add("leaving");
    // Out of reach at once, though it fades.
    shown.node.inert = true;
    setTimeout(() => shown.node.remove(), 200);
    if (hadFocus && this.cameFrom?.isConnected) this.cameFrom.focus({ preventScroll: true });
    this.cameFrom = null;
  }

  /** Whether the member is in the card: the pointer is on it or it holds the focus. */
  private held(shown: Shown): boolean {
    return shown.pointerInside === true || shown.node.contains(this.root.activeElement);
  }

  /** Goes away by itself, and waits while the pointer or the focus is inside (decision 13). */
  private leavesAlone(shown: Shown): void {
    const arm = (ms: number) => {
      clearTimeout(shown.timer);
      shown.timer = setTimeout(() => {
        if (!this.held(shown)) this.close(shown);
      }, ms);
    };
    shown.node.addEventListener("pointerenter", () => {
      shown.pointerInside = true;
      clearTimeout(shown.timer);
    });
    shown.node.addEventListener("pointerleave", () => {
      shown.pointerInside = false;
      arm(STAYS_AFTER_MS);
    });
    shown.node.addEventListener("focusin", () => clearTimeout(shown.timer));
    shown.node.addEventListener("focusout", () => arm(STAYS_AFTER_MS));
    arm(STAYS_MS);
  }

  private closeButton(): HTMLButtonElement {
    const close = this.el("button", { className: "close", type: "button" }, "×");
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", (event) => {
      if (event.isTrusted) this.close();
    });
    return close;
  }

  /**
   * Moves the keyboard into the card that is there (#774): a card that confirms a save, or a
   * message with something to press. False when there is none to go to, and for a message that
   * asks to connect once the extension is connected.
   */
  focusCard(connected: boolean): boolean {
    const { shown } = this;
    if (!shown || (shown.kind !== "card" && (!shown.action || connected))) return false;
    const active = this.host.ownerDocument.activeElement;
    if (active !== this.host) this.cameFrom = active instanceof HTMLElement ? active : null;
    shown.node.focus({ preventScroll: true });
    return true;
  }

  /** What is under way, from the moment of the click (#778). It makes way for how it went. */
  showWorking(text: string): void {
    const { shown } = this;
    const line = shown?.kind === "saving" ? shown.node.firstElementChild : null;
    if (line) line.textContent = text;
    else
      this.show({
        kind: "saving",
        node: this.el(
          "section",
          { className: "card working" },
          this.el("div", { className: "saving" }, text),
        ),
      });
    this.say(text);
  }

  /** Says again what is under way, once a part of it is over; nothing when the card is gone. */
  stillWorking(text: string): void {
    const line = this.shown?.kind === "saving" ? this.shown.node.firstElementChild : null;
    if (line && line.textContent !== text) line.textContent = text;
  }

  /** A card's own line for how a change went; a small live region of its own. */
  private reporter(status: HTMLElement) {
    const report = (promise: Promise<unknown>, done: string) => {
      status.textContent = "Saving…";
      promise.then(
        () => {
          status.textContent = done;
        },
        (error: Error) => {
          status.textContent = unbroken(`Not saved. ${error.message}`);
        },
      );
    };
    return { report };
  }

  /**
   * The Collections of the save card (decisions 200 and 835), at its foot: they arrive after the
   * card, and there they move nothing that is already under the pointer (#778).
   */
  addCollections(itemId: string, options: CollectionsOptions): void {
    const { shown } = this;
    if (shown?.kind !== "card" || shown.itemId !== itemId || !shown.status) return;
    if (shown.node.querySelector(".collections")) return;
    const { report } = this.reporter(shown.status);
    const selected = new Set(options.selected);
    const chips = this.el("div", { className: "chips collections", role: "group" });
    chips.setAttribute("aria-label", "Collections");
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
        // Esc empties the field first, as in the reader's details; the next one closes the card.
        event.preventDefault();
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
    shown.node.append(chips);
  }

  /** A note field that saves when it is left, with Cmd or Ctrl and Enter, and as its card goes. */
  private noteField(
    onNote: (body: string) => Promise<void>,
    report: (promise: Promise<unknown>, done: string) => void,
  ) {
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
      const saving = onNote(body).then(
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

    return { note, saveNote };
  }

  /**
   * The card after a save or a highlight: what was done, a note, and for a save its shelf and,
   * once they are known, its Collections. Then it goes away by itself (decision 13).
   */
  showCard(options: {
    title: string;
    itemId: string;
    /** A line under the title, for what the member should know about this save. */
    line?: string | null;
    /** For a page just saved: the shelf it went to, and the move to another (#779). */
    shelf?: { on: Shelf; move: (shelf: Shelf) => Promise<void>; title: (shelf: Shelf) => string };
    onNote: (body: string) => Promise<void>;
    /** The item in the web app, linked as "Open in Ink & Wit". */
    openHref: string;
  }): void {
    const status = this.el("div", { className: "status", role: "status" });
    const { report } = this.reporter(status);
    const words = this.el("span", { className: "words", id: "title" }, unbroken(options.title));
    const { note, saveNote } = this.noteField(options.onNote, report);
    const where = this.el("div", { className: "where" });
    const line = options.line ? this.el("p", { className: "line" }, unbroken(options.line)) : null;
    if (options.shelf) where.append(this.shelves(options.shelf, words, report));
    else if (line) where.append(line);
    where.append(
      this.el(
        "a",
        { href: options.openHref, target: "_blank", rel: "noopener" },
        unbroken("Open in Ink & Wit"),
      ),
    );
    const tick = this.el("span", { className: "tick" }, "✓");
    tick.setAttribute("aria-hidden", "true");
    const card = this.el(
      "section",
      { className: "card confirmation", tabIndex: -1, role: "group" },
      this.el("div", { className: "title" }, tick, words, this.closeButton()),
      ...(line && options.shelf ? [line] : []),
      where,
      note,
      status,
    );
    card.setAttribute("aria-labelledby", "title");
    const shown: Shown = {
      kind: "card",
      node: card,
      itemId: options.itemId,
      leave: saveNote,
      status,
    };
    this.show(shown);
    this.leavesAlone(shown);
    this.say([options.title, options.line].filter(Boolean).join(". "));
  }

  /** Reading and Reference, of which the page's own is pressed. */
  private shelves(
    {
      on,
      move,
      title,
    }: { on: Shelf; move: (s: Shelf) => Promise<void>; title: (s: Shelf) => string },
    words: HTMLElement,
    report: (promise: Promise<unknown>, done: string) => void,
  ): HTMLElement {
    const group = this.el("div", { className: "chips", role: "group" });
    group.setAttribute("aria-label", "Shelf");
    let current = on;
    // One move after another, so the last one pressed is the last one kept.
    let moves: Promise<unknown> = Promise.resolve();
    const buttons = OFFERED.map((shelf) => {
      const button = this.el("button", { className: "shelf", type: "button" }, SHELVES[shelf]);
      button.addEventListener("click", (event) => {
        if (!event.isTrusted || current === shelf) return;
        const before = current;
        press(shelf);
        const moved = moves.then(() => move(shelf));
        moves = moved.catch(() => {});
        // A move that failed is taken back, unless another was pressed since.
        moved.catch(() => {
          if (current === shelf) press(before);
        });
        report(moved, `Moved to ${SHELVES[shelf]}.`);
      });
      return { shelf, button };
    });
    const press = (shelf: Shelf) => {
      current = shelf;
      words.textContent = unbroken(title(shelf));
      for (const each of buttons)
        each.button.setAttribute("aria-pressed", String(each.shelf === shelf));
    };
    press(on);
    group.append(...buttons.map(({ button }) => button));
    return group;
  }

  /**
   * A short message in the card's place. A failure and a message with a button stay until they
   * are closed or used (#773); a plain word that something was done leaves by itself. Said while
   * the member is in a card, that word goes on the card's own line, and the card stays.
   */
  showMessage(
    text: string,
    options: { failed?: boolean; action?: { label: string; onClick: () => void } } = {},
  ): void {
    const { action, failed } = options;
    const { shown: before } = this;
    if (!failed && !action && before?.kind === "card" && before.status && this.held(before)) {
      before.status.textContent = unbroken(text);
      return;
    }
    const words = this.el("p", {}, this.el("span", { id: "message" }, unbroken(text)));
    const card = this.el("section", { className: "card message", tabIndex: -1, role: "group" });
    card.setAttribute("aria-labelledby", "message");
    const shown: Shown = { kind: "message", node: card, action: action !== undefined };
    if (action) {
      const button = this.el("button", { className: "action", type: "button" }, action.label);
      button.addEventListener("click", (event) => {
        if (!event.isTrusted) return;
        this.close(shown);
        action.onClick();
      });
      words.append(this.el("br"), button);
    }
    card.append(words, this.closeButton());
    this.show(shown);
    if (failed || action) {
      // Read at once, and only the sentence: the alert holds nothing to press.
      const sentence = words.firstElementChild as HTMLElement;
      sentence.setAttribute("role", "alert");
    } else {
      this.leavesAlone(shown);
      this.say(text);
    }
  }

  /** Whether the member is writing or pointing in a card, which then is not replaced. */
  busy(): boolean {
    return this.shown?.kind === "card" && this.held(this.shown);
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
    const close = this.el("button", { className: "close", type: "button" }, "×");
    close.setAttribute("aria-label", "Close");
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
    const count =
      lost.length === 1
        ? "1 highlight is no longer on this page"
        : `${lost.length} highlights are no longer on this page`;
    const panel = this.el(
      "section",
      { className: "card lost" },
      this.el("div", { className: "title" }, this.el("span", { className: "words" }, count), close),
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
