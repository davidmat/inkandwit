/**
 * The Shared work page (decisions 999 and 1001): how much work on public pages is kept once for
 * everybody, and the one thing an admin does with it, which is to take away all that was made
 * from one address. Nothing here names a member, a library or an address: shared work is kept
 * under codes, and the address the admin types is turned into one and not kept.
 */
import type { PortalSharedWork, SharedKind } from "@library/schema";
import type { FC } from "hono/jsx";
import { size } from "./format";
import type { Typed } from "./route";
import { Sure } from "./sure";

const WHOLE = new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 });

/** What each kind of work is, in the portal's words. */
export const SHARED_KIND_WORDS: Record<SharedKind, string> = {
  fetch: "Pages as they were read (kept for a day)",
  extract: "The text read from a page",
  transcript: "What is said in a video or a recording",
  describe: "What a figure shows",
  gist: "Summaries",
  embed: "Embeddings",
};

export const SharedPage: FC<{
  shared: PortalSharedWork;
  /** What the last change did, or why it did nothing. */
  done?: string;
  error?: string;
  /** What was typed and refused. */
  typed?: Typed;
}> = ({ shared, done, error, typed }) => (
  <>
    <header class="head">
      <div>
        <h1>Shared work</h1>
        <p class="lede">
          Work on a public page is done once for everybody who saves it: reading the page, taking
          its text, describing its figures and hearing what it plays. It is kept under a code made
          from the page's address, without the address and without who saved it, and goes 30 days
          after it was last asked for. A member's own copy is in their library and does not depend
          on it.
        </p>
      </div>
    </header>
    {shared.here ? (
      <section class="table-wrap" aria-label="What is kept" tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Kind of work</th>
              <th scope="col" class="num">
                Pieces
              </th>
              <th scope="col" class="num">
                Size
              </th>
            </tr>
          </thead>
          <tbody>
            {shared.figures.map((row) => (
              <tr>
                <th scope="row">{SHARED_KIND_WORDS[row.kind]}</th>
                <td class="num">{WHOLE.format(row.entries)}</td>
                <td class="num">{size(row.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    ) : (
      <p class="error" role="alert">
        Shared work does not answer. Saving goes on without it: each save does its own work.
      </p>
    )}
    <section class="card workload" aria-labelledby="remove">
      <h2 id="remove">Remove a page's work</h2>
      <p>
        For a page that should not be kept: its owner asked, or it was public by mistake. All work
        made from the address goes at once, and none is kept for it from then on. Copies in members'
        libraries are theirs and stay. The address is not kept, and the audit log holds its code
        alone.
      </p>
      {error ? (
        <p class="error" role="alert">
          {error}
        </p>
      ) : null}
      {done ? <p role="status">{done}</p> : null}
      <form method="post" action="/shared-work">
        <p>
          <label>
            The page's address
            <br />
            <input
              name="address"
              type="url"
              class="address"
              value={typed?.address ?? ""}
              required
              autocomplete="off"
            />
          </label>
        </p>
        <Sure>Delete all work made from this address for good, whoever uses it</Sure>
        <div class="actions">
          <button type="submit" name="removed" value="1" class="danger">
            Remove and keep none
          </button>
          {/* Nothing is lost by this one, so it asks for no tick. */}
          <button type="submit" name="removed" value="0" formnovalidate>
            Let it in again
          </button>
        </div>
      </form>
    </section>
    <section class="card workload" aria-labelledby="repeat">
      <h2 id="repeat">After its database was lost</h2>
      <p>
        Which addresses were removed is kept with shared work, and is in no backup. If that database
        was lost or made anew, this tells it every removal again from the audit log. An address that
        was let in again stays in.
      </p>
      <form method="post" action="/shared-work/repeat">
        <div class="actions">
          <button type="submit">Repeat the removals</button>
        </div>
      </form>
    </section>
  </>
);
