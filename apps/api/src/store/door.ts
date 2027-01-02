import type { MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import type { AppEnv } from "../auth";
import { MEMBER_HEADER } from "./member-store";
import { closed, MOVING, MOVING_RETRY_SECONDS } from "./moving";

/**
 * The door to a member's store (decisions 998 and 1005, #555).
 *
 * A library's request is handed to its member's store here and nowhere else, after the session
 * check, and the store is found by the session's own member: no parameter, body or header of the
 * request chooses it. So another member's id can never reach a store, whatever a route does with
 * it afterwards.
 *
 * A member whose library is still in D1 (`shared`) passes through. For a member whose
 * library is their `own`, a route is answered by the store once it is in `IN_STORE`, by the
 * register's database when it reads nothing of a library (`AT_REGISTER`), and otherwise not at
 * all: answering from D1 would show an empty library as if it were theirs. #556 brings the routes
 * over, a few at a time.
 */

/** Where every store is made: its contents stay in the European Union (decision 1005). */
export const STORE_JURISDICTION = "eu";

/**
 * A member's store. Only the door, `libraryOf` (`remote.ts`), an account's removal and the tests
 * of the store itself call this.
 *
 * The local runtime has no jurisdictions ("not implemented in workerd"), so a store made on a
 * developer's machine or in a test is made without one. Everywhere else it is asked for, and a
 * store is never made outside it: there is no way back for one that was.
 */
export const storeOf = (env: Pick<Env, "MEMBER_STORE" | "ENVIRONMENT">, member: string) =>
  (env.ENVIRONMENT === "local"
    ? env.MEMBER_STORE
    : env.MEMBER_STORE.jurisdiction(STORE_JURISDICTION)
  ).getByName(member);

/**
 * Routes a store answers: each reads and writes the member's own tables only (#556).
 * `door.test.ts` measures every route of the contract and fails when one listed here reaches a
 * table of another place. It holds each read to the answer the database gave for the same
 * library, and each change to what the database kept after the same change.
 *
 * A change is here only when it was measured doing its work. What it hands to the queue or asks
 * of the Librarian is done where the library is (#557), and the test reads each handler: one
 * that is given the whole environment is named there with what it does with it.
 */
export const IN_STORE = [
  "GET /shelves",
  "GET /items",
  "GET /up-next",
  "GET /items/:id",
  "GET /items/:id/report",
  "GET /items/:id/content",
  "GET /items/:id/file",
  "GET /items/:id/assets/:name",
  "GET /items/:id/layout",
  "GET /items/:id/media",
  "GET /items/:id/enrichment",
  "GET /items/:id/highlights",
  "GET /highlights/:id/media",
  "GET /collections",
  "GET /collections/:id",
  "GET /items/:id/collections",
  "GET /items/:id/links",
  "GET /highlights/:id/links",
  "GET /relation-types",
  "GET /topics",
  "GET /topics/:id",
  "GET /encyclopedia",
  "GET /page-kinds",
  "GET /pages",
  "GET /pages/:id",
  "GET /pages/:id/revisions/:revision",
  "GET /changes",
  "GET /sync",
  "GET /sources",
  "GET /sources/export",
  "GET /sources/:id",
  "GET /entries",
  "GET /entries/:id",
  "GET /entries/:id/content",
  "GET /activity",
  "GET /bulletin",
  "GET /cards/:id",
  "GET /chat",
  "GET /acquisitions",
  "GET /membership/export",
  "GET /membership/export/archive",
  "GET /interests",
  "GET /memories",
  "GET /pitches",
  "GET /pitches/:id",
  "GET /drafts",
  "GET /drafts/:id",
  // Reads whose part of the register is asked through `registerOf` (decision 1007).
  "GET /search",
  "GET /membership",
  "GET /membership/card",
  // An answer as the Librarian writes it, read from the library's own table.
  "GET /chat/:id/stream",
  // Changes.
  "PATCH /items/:id",
  "POST /items/:id/report",
  "DELETE /items/:id/report",
  "PUT /items/:id/progress",
  "POST /items/:id/opened",
  "POST /pages/:id/opened",
  "POST /pages/:id/revisions/:revision/restore",
  "DELETE /highlights/:id",
  "POST /collections",
  "PATCH /collections/:id",
  "DELETE /collections/:id",
  "POST /collections/:id/items",
  "DELETE /collections/:id/items/:itemId",
  "PUT /items/:id/collections",
  "PATCH /links/:id",
  "POST /sources/discover",
  "PATCH /sources/:id",
  "DELETE /sources/:id",
  "POST /entries/read",
  "POST /entries/:id/read",
  "POST /cards/seen",
  "POST /cards/:id/dismiss",
  "POST /acquisitions/:id/decline",
  "PUT /interests",
  "POST /memories",
  "PATCH /memories/:id",
  "DELETE /memories/:id",
  "POST /pitches/:id/dismiss",
  "POST /drafts",
  "PATCH /drafts/:id",
  "DELETE /drafts/:id",
  "POST /drafts/:id/publish",
  "DELETE /drafts/:id/publish",
  "PATCH /membership",
  "POST /activity/:id/undo",
  // Changes that hand work to the queue, whose stages work where the library is (#557).
  "POST /items",
  "POST /entries/:id/save",
  "POST /acquisitions/:id/accept",
  "POST /webmcp/items",
  "POST /items/:id/enrich",
  "DELETE /notes/:id",
  "POST /sources/:id/check",
  "POST /sources/check",
  "POST /sources/folder",
  // Changes measured on a library made ready for them: an item in Deleted, a recording in a
  // body, a video, a card with something to do, an answer that cites the library.
  "POST /uploads",
  "DELETE /items/:id",
  "POST /items/:id/restore",
  "POST /deleted/empty",
  "POST /collections/:id/restore",
  "PUT /items/:id/media/place",
  "POST /items/:id/media/transcript",
  "POST /items/:id/transcript",
  "POST /items/:id/visual-pass",
  "POST /items/:id/captures",
  "POST /highlights/:id/describe",
  "POST /cards/:id/act",
  "POST /chat/:id/page",
  "POST /links/check",
  "POST /sources",
  "POST /sources/make",
  "POST /sources/import",
  // Changes that mark new material for the Encyclopedia, which the store's alarm takes up (#557).
  "PUT /items/:id/shelf",
  "POST /items/:id/highlights",
  "POST /notes",
  "PATCH /notes/:id",
  "POST /pages/:id/comments",
  "POST /comments/:id/replies",
  "POST /webmcp/items/:id/highlights",
  "POST /webmcp/items/:id/notes",
  "POST /webmcp/pages/:id/comments",
  // Changes that ask the Librarian, whose runs and tools work where the library is (#557).
  "POST /chat",
  "GET /webmcp/pages/:id",
  "GET /webmcp/bulletin",
  "POST /webmcp/ask",
  "POST /pitches/:id/draft",
] as const;

/**
 * Routes of `IN_STORE` that also ask the register, each with what it asks. The code that asks
 * finds the register from the library's database (`registerOf`, decision 1007), so inside a
 * store the question goes to D1 and the store refuses nothing.
 */
const MARKED =
  "in the shared database the time of a mark is written in the account's row; a store hears the mark itself and sets its alarm";

export const WITH_REGISTER: Record<string, string> = {
  "GET /search": "the month's fair-use level, the AI settings and whether vectors are rewritten",
  "GET /membership": "the month's fair-use level",
  "GET /membership/card": "the account's name, its date and its number",
  "GET /membership/export/archive":
    "the account's own row and the tables it keeps outside the library, each read where it lives",
  "PATCH /membership": "the month's fair-use level",
  "POST /activity/:id/undo": "the ledger, when a page it brings back is embedded again",
  "POST /pages/:id/revisions/:revision/restore":
    "the ledger, when the page is embedded again with what it says now",
  "POST /items": "the day's saves, held in the ledger before the item is made (decision 1007)",
  "POST /uploads":
    "room for the file and the day's saves, both held before the item is made (decisions 870 and 1007)",
  "POST /entries/:id/save":
    "the day's saves, held in the ledger before the item is made (decision 1007)",
  "POST /acquisitions/:id/accept":
    "the day's saves, held in the ledger before the item is made (decision 1007)",
  "POST /webmcp/items":
    "the day's saves, held in the ledger before the item is made (decision 1007)",
  "POST /items/:id/restore": MARKED,
  "POST /items/:id/captures":
    "room for the picture, held before it is kept, and the mark of new material as above",
  "POST /sources/make":
    "the day's count of feeds made and the ledger, when a model writes the page's recipe",
  "PUT /items/:id/shelf": MARKED,
  "POST /items/:id/highlights": MARKED,
  "POST /notes": MARKED,
  "PATCH /notes/:id": MARKED,
  "POST /pages/:id/comments": MARKED,
  "POST /comments/:id/replies": MARKED,
  "POST /webmcp/items/:id/highlights": MARKED,
  "POST /webmcp/items/:id/notes": MARKED,
  "POST /webmcp/pages/:id/comments": MARKED,
  "POST /chat": "the ledger, and where the member's Librarian is",
  "GET /chat": "where the member's Librarian is, for an answer that seems lost",
  "GET /chat/:id/stream": "where the member's Librarian is, which holds the answer being written",
  "POST /webmcp/ask": "where the member's Librarian is, whose run asks the ledger",
  "POST /pitches/:id/draft": "where the member's Librarian is, whose run asks the ledger",
};

/** Routes that reach nothing of a library, and so stay with the register for every member. */
export const AT_REGISTER = [
  "GET /me",
  "GET /setup",
  "GET /connectors",
  "GET /librarian/runs",
  "GET /membership/email",
  "GET /membership/ways",
  "GET /membership/extensions",
  "GET /membership/assistants",
  "GET /membership/data-requests",
  "GET /announcement",
  "GET /invites",
  "GET /push/devices",
  "GET /push/key",
  // Changes.
  "DELETE /membership/extensions/:id",
  "DELETE /membership/assistants/:id",
  "POST /invites",
  "DELETE /invites/:id",
  "POST /membership/data-requests",
  "PUT /announcement/seen",
  "POST /client-errors",
  "POST /app-faults",
  "POST /push/devices",
  "POST /push/apps",
  "DELETE /push/devices/:id",
  "POST /push/devices/:id/test",
  // The account itself: its address, the ways into it, and leaving. An account whose library is
  // in a store is closed like any other; the store is emptied when its time has come.
  "POST /membership/email",
  "POST /membership/passkeys/options",
  "POST /membership/passkeys/verify",
  "DELETE /membership/passkeys/:id",
  "DELETE /membership/google",
  "POST /membership/leave",
] as const;

/** What a member whose library has moved is told about a route that has not. */
export const NOT_MOVED = "This part of your library is not ready yet. Try again later.";

/**
 * On staging and locally, a signed-in member may ask for one answer from their store while their
 * library is still in D1, to time the way there (`docs/member-stores.md`). Never on production,
 * and only a read: a change would be kept in a store nobody reads.
 */
export const TRIAL_HEADER = "Library-Store-Trial";

const pattern = (route: string): RegExp => {
  const [method, path] = route.split(" ") as [string, string];
  return new RegExp(`^${method} ${path.replace(/:\w+/g, "[^/]+")}/?$`);
};
const STORE_ROUTES = IN_STORE.map(pattern);
const REGISTER_ROUTES = AT_REGISTER.map(pattern);

/** Where a request is answered for a member whose library is their own. */
export function placeOf(method: string, path: string): "store" | "register" | null {
  const asked = `${method} ${path}`;
  if (STORE_ROUTES.some((route) => route.test(asked))) return "store";
  if (REGISTER_ROUTES.some((route) => route.test(asked))) return "register";
  return null;
}

export const door: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Inside a store already: the routes below answer from it.
  if (c.env.MEMBER !== undefined) return next();
  if (c.var.store === "moving") {
    // The library is being copied into its store (#560): it is read where it still is, and a
    // change waits. One the door knows as the library's is answered here, before it does any
    // work; anything else meets a database that refuses to change a library's table.
    if (c.req.method !== "GET" && placeOf(c.req.method, c.req.path) === "store")
      return c.json({ error: MOVING }, 503, { "Retry-After": String(MOVING_RETRY_SECONDS) });
    c.env = { ...c.env, DB: closed(c.env.DB) };
    return next();
  }
  const own = c.var.store === "own";
  const asked =
    !own &&
    c.env.ENVIRONMENT !== "production" &&
    c.req.method === "GET" &&
    c.req.header(TRIAL_HEADER) === "1";
  if (!own && !asked) return next();
  const place = placeOf(c.req.method, c.req.path);
  // The trial's header opens nothing but a route the store answers.
  if (place === "register" || (asked && place !== "store")) return next();
  if (place !== "store") {
    // An address no route answers is not a part of a library: it is "not found", as for anybody.
    // Whatever does have a route and no place here stays shut.
    if (!matchedRoutes(c).some((route) => !route.path.endsWith("*"))) return next();
    return c.json({ error: NOT_MOVED }, 503, { "Retry-After": "3600" });
  }
  const headers = new Headers(c.req.raw.headers);
  // Set, never added to: a header of this name sent by the caller is gone.
  headers.set(MEMBER_HEADER, c.var.userId);
  // A redirect the store answers with is the caller's to follow, as it is the Worker's own.
  return storeOf(c.env, c.var.userId).fetch(
    new Request(c.req.raw, { headers, redirect: "manual" }),
  );
};
