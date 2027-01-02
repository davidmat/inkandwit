/**
 * The Stores page (decision 1164): where the libraries live, in the shared database or each in a
 * store of its member's own (decision 998), and the asking for moves. Counts only: nothing here
 * names a member or shows a library.
 */
import { MOVES_AT_ONCE, type MoveFailure, type PortalStores } from "@library/schema";
import type { FC } from "hono/jsx";
import { Fresh } from "./fresh";
import { Sure } from "./sure";

const WHOLE = new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 });

/** Why a move ended without its library in the store, in the portal's words. */
export const MOVE_FAILURE_WORDS: Record<MoveFailure, string> = {
  differs: "The copy still differed from the library after it was made three times",
  tries: "A step failed five times in a row",
  account: "The account was closed while its library was on its way",
  holds:
    "The store says the library lives there already, so nothing was changed: the database is behind the stores, and the run “register” of Back up or restore puts it right",
};

const libraries = (n: number) => (n === 1 ? "1 library" : `${WHOLE.format(n)} libraries`);

export const StoresPage: FC<{
  stores: PortalStores;
  /** Whether the page was asked to keep itself up to date. */
  live?: boolean;
  /** What the last press did. */
  done?: string;
  error?: string;
}> = ({ stores, live = false, done, error }) => {
  const { places, mine } = stores;
  const next = Math.min(MOVES_AT_ONCE, places.shared);
  return (
    <>
      <header class="head">
        <div>
          <h1>Stores</h1>
          <p class="lede">
            A library lives in the shared database or in a store of its member's own. A move copies
            it into its store, compares the two, and only then turns the library over and deletes
            its rows in the database. While a library is on its way its member reads as ever and a
            change waits a moment. A move that fails leaves the library where it was. This page
            shows numbers, never a library.
          </p>
          <Fresh path="/stores" live={live} busy={stores.open > 0} />
        </div>
      </header>
      <section class="table-wrap" aria-label="Where the libraries live" tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Where</th>
              <th scope="col" class="num">
                Libraries
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">In the shared database</th>
              <td class="num">{WHOLE.format(places.shared)}</td>
            </tr>
            <tr>
              <th scope="row">On their way</th>
              <td class="num">{WHOLE.format(places.moving)}</td>
            </tr>
            <tr>
              <th scope="row">In a store of their own</th>
              <td class="num">{WHOLE.format(places.own)}</td>
            </tr>
          </tbody>
        </table>
      </section>
      <section class="card workload" aria-labelledby="move">
        <h2 id="move">Move libraries</h2>
        {error ? (
          <p class="error" role="alert">
            {error}
          </p>
        ) : null}
        {done ? <p role="status">{done}</p> : null}
        {stores.open ? (
          <p>
            <span class="chip" role="status">
              {stores.open === 1 ? "1 move" : `${WHOLE.format(stores.open)} moves`} under way
            </span>
          </p>
        ) : null}
        {stores.stuck ? (
          <p class="error" role="alert">
            {stores.stuck === 1
              ? "1 move has been open for more than an hour. A move takes minutes, and this one"
              : `${WHOLE.format(stores.stuck)} moves have been open for more than an hour. A move takes minutes, and these`}{" "}
            cannot finish: its member reads their library, and its scheduled work waits.
          </p>
        ) : null}
        {mine === "shared" ? (
          <>
            <p>
              Your own library goes first, so that what a move does is seen on it before on a
              member's. The others can be asked for once it lives in its store.
            </p>
            <form method="post" action="/stores/move">
              <input type="hidden" name="who" value="mine" />
              {live ? <input type="hidden" name="live" value="1" /> : null}
              <Sure>
                Move it for good: a library that has moved does not come back to the shared database
              </Sure>
              <button type="submit">Move my own library</button>
            </form>
          </>
        ) : mine === "moving" ? (
          <p>Your own library is on its way. The others can be asked for once it has arrived.</p>
        ) : next > 0 ? (
          <>
            <p>
              Your own library lives in its store. The others go {MOVES_AT_ONCE} at a press, the
              oldest accounts first; press again when a group has arrived.
            </p>
            <form method="post" action="/stores/move">
              <input type="hidden" name="who" value="next" />
              {live ? <input type="hidden" name="live" value="1" /> : null}
              <Sure>
                Move {libraries(next)} for good: none of them comes back to the shared database
              </Sure>
              <button type="submit">Move the next {libraries(next)}</button>
            </form>
          </>
        ) : (
          <p>No library is left in the shared database to ask for.</p>
        )}
      </section>
      {stores.failed.length ? (
        <section class="table-wrap" aria-label="Moves that failed" tabindex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">A move failed, and the library is where it was before</th>
                <th scope="col" class="num">
                  Libraries
                </th>
              </tr>
            </thead>
            <tbody>
              {stores.failed.map((row) => (
                <tr>
                  <th scope="row">{MOVE_FAILURE_WORDS[row.reason]}</th>
                  <td class="num">{WHOLE.format(row.libraries)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </>
  );
};
