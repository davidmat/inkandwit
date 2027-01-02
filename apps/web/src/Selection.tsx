/**
 * Choosing several rows of a list and moving them at once (#872). "Select", or `x` on a row, turns
 * the rows into boxes to tick; Shift chooses a run; a bar that stays in sight says how many are
 * chosen and holds the moves all of them have. Escape, Done and a move end it.
 */
import type { Item, Shelf } from "@library/schema";
import { useEffect, useRef, useState } from "react";
import { Status } from "./announce";
import { type ItemActions, NARROW, type Picking } from "./ItemActions";
import { Menu } from "./Layout";
import { movesFor } from "./Library";
import { useMedia } from "./use-media";

export interface Selection {
  on: boolean;
  chosen: Item[];
  /** Every row on screen is chosen. */
  all: boolean;
  /** The moves that every chosen item has. */
  moves: { to: Shelf; label: string }[];
  start: () => void;
  end: () => void;
  toggle: (id: string) => void;
  chooseAll: () => void;
  chooseNone: () => void;
  move: (to: Shelf) => Promise<void>;
  remove: () => Promise<void>;
  /** What a row needs to draw its box; undefined while nothing is being chosen. */
  forRow: (id: string) => Picking | undefined;
}

/** `of` names the list: another view or filter starts with nothing chosen. */
export function useSelection(items: Item[], of: string, actions: ItemActions): Selection {
  const [picked, setPicked] = useState<{ of: string; ids: Set<string> } | null>(null);
  /** The row pressed last, where a run with Shift starts. */
  const from = useRef<string | null>(null);
  const on = picked?.of === of;
  const ids = on ? picked.ids : new Set<string>();
  const chosen = items.filter((item) => ids.has(item.id));
  const choose = (next: Iterable<string>) => setPicked({ of, ids: new Set(next) });
  const end = () => {
    from.current = null;
    setPicked(null);
  };

  const pick = (id: string, run: boolean) => {
    const next = new Set(ids);
    const to = !next.has(id);
    const start = run ? items.findIndex((item) => item.id === from.current) : -1;
    const stop = items.findIndex((item) => item.id === id);
    const rows =
      start < 0
        ? [id]
        : items.slice(Math.min(start, stop), Math.max(start, stop) + 1).map((i) => i.id);
    for (const row of rows) {
      if (to) next.add(row);
      else next.delete(row);
    }
    from.current = id;
    choose(next);
  };

  const [first, ...others] = [...new Set(chosen.map((item) => item.shelf))];
  const moves = (first ? movesFor(first) : []).filter((move) =>
    others.every((shelf) => movesFor(shelf).some((m) => m.to === move.to)),
  );

  return {
    on,
    chosen,
    all: chosen.length === items.length,
    moves,
    start: () => choose([]),
    end,
    toggle: (id) => pick(id, false),
    chooseAll: () => choose(items.map((item) => item.id)),
    chooseNone: () => choose([]),
    // The choice ends with its move, and the rows that could not be moved are named in a notice.
    move: (to) => {
      end();
      return actions.move(chosen, to);
    },
    remove: () => {
      end();
      return actions.remove(chosen);
    },
    forRow: (id) =>
      on ? { picked: ids.has(id), onPick: (run: boolean) => pick(id, run) } : undefined,
  };
}

/**
 * Starts and ends choosing. It stays where it is, so the keyboard keeps its place on it; while
 * there is no list yet its room is held, so that nothing under it moves when the list comes.
 */
export function SelectButton({ selection, ready }: { selection: Selection; ready: boolean }) {
  return (
    <button
      type="button"
      className="quiet-action list-select"
      style={ready ? undefined : { visibility: "hidden" }}
      onClick={selection.on ? selection.end : selection.start}
    >
      {selection.on ? "Done" : "Select"}
    </button>
  );
}

/** What is chosen and what can be done with it, in sight while the list scrolls under it. */
export function SelectionBar({ selection }: { selection: Selection }) {
  const { chosen, moves } = selection;
  const narrow = useMedia(NARROW);
  const bar = useRef<HTMLDivElement>(null);
  // Its buttons go with it when a move ends the choice: the keyboard is then given to the page's
  // own Select, which is where the list begins.
  useEffect(() => {
    const element = bar.current;
    return () => {
      if (element?.contains(document.activeElement) || document.activeElement === document.body)
        (
          document.querySelector<HTMLElement>(".list-select") ?? document.getElementById("content")
        )?.focus({ preventScroll: true });
    };
  }, []);
  const count = chosen.length === 0 ? "Nothing selected" : `${chosen.length} selected`;
  // A phone has room for one move in words; the others are in its menu.
  const inRow = narrow ? moves.slice(0, 1) : moves;
  const inMenu = narrow ? moves.slice(1) : [];
  return (
    <div ref={bar} className="selection-bar" role="toolbar" aria-label="Selected items">
      <Status className="selection-count">{count}</Status>
      <button
        type="button"
        className="quiet-action"
        onClick={selection.all ? selection.chooseNone : selection.chooseAll}
      >
        {selection.all ? "None" : "All shown"}
      </button>
      <span className="grow" />
      {inRow.map((move) => (
        <button
          key={move.to}
          type="button"
          className="small"
          onClick={() => void selection.move(move.to)}
        >
          {move.label}
        </button>
      ))}
      {narrow && chosen.length ? (
        <Menu label="More for the selected items">
          {inMenu.map((move) => (
            <button key={move.to} type="button" onClick={() => void selection.move(move.to)}>
              {move.label}
            </button>
          ))}
          {inMenu.length ? <hr /> : null}
          <button type="button" className="danger" onClick={() => void selection.remove()}>
            Delete
          </button>
        </Menu>
      ) : chosen.length ? (
        <button type="button" className="small danger" onClick={() => void selection.remove()}>
          Delete
        </button>
      ) : null}
    </div>
  );
}
