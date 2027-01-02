/**
 * What can be done with a list as a whole, in one menu beside its name or its tabs (#877), as the
 * iPhone app has it (decision 1442): choose several rows, or turn the list round.
 */
import type { ItemOrder } from "@library/schema";
import { useEffect, useRef } from "react";
import { Icon } from "./Icon";
import { Menu } from "./Layout";
import type { Selection } from "./Selection";

/**
 * While rows are chosen, Done stands where the menu was and takes the keyboard from it. While
 * there is no list yet the room is held, so that nothing beside it moves when the list comes.
 */
export function ListOptions({
  selection,
  order,
  onTurn,
  ready,
}: {
  selection: Selection;
  order: ItemOrder;
  onTurn: () => void;
  ready: boolean;
}) {
  const done = useRef<HTMLButtonElement>(null);
  const fromMenu = useRef(false);
  const { on } = selection;
  useEffect(() => {
    if (on && fromMenu.current) done.current?.focus();
    fromMenu.current = false;
  }, [on]);
  return (
    <div className="list-options" style={ready ? undefined : { visibility: "hidden" }}>
      {on ? (
        <button ref={done} type="button" className="quiet-action" onClick={selection.end}>
          Done
        </button>
      ) : (
        <Menu label="List options">
          <button
            type="button"
            onClick={() => {
              fromMenu.current = true;
              selection.start();
            }}
          >
            Select
          </button>
          <button
            type="button"
            className="menu-check"
            aria-pressed={order === "oldest"}
            onClick={onTurn}
          >
            Oldest first
            {order === "oldest" ? <Icon name="check" size={16} /> : null}
          </button>
        </Menu>
      )}
    </div>
  );
}
