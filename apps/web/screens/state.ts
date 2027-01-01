/**
 * The state a screen is drawn in, and how the demo API answers in it. It comes from
 * `localStorage["screens.state"]`:
 * `ready` (the default), `empty`, `loading` (page data never arrives), `error` (page data fails)
 * `signed-out` or `offline` (no network, and page data not kept on the device, as the service
 * worker answers then), `member` (signed in to an account that is not an admin's) or `leaving`
 * (signed out, and signing in finds an account its member deleted and can still keep), or
 * `nothing-to-read` (the Reading shelf is read through, and the library holds the rest). The
 * account and its Collections always load, so the shell is drawn. A test that wants a page drawn
 * again while its data is on the way sets `localStorage["screens.hold"]` once the first draw is
 * there: page data asked for after that never arrives.
 */
import type { Item } from "@library/schema";
import { ApiError } from "../src/api.ts";
import { NO_ANSWER, NOT_THERE } from "../src/failures.ts";
import { OFFLINE_MESSAGE } from "../src/offline-rules.ts";
import * as F from "./fixtures.ts";
import type { State } from "./screen.ts";

export const state = (localStorage.getItem("screens.state") ?? "ready") as State;

export const never = <T>() => new Promise<T>(() => {});

export const fail = () =>
  Promise.reject(
    state === "offline" ? new ApiError(503, OFFLINE_MESSAGE) : new ApiError(500, NO_ANSWER),
  );

/** Asked on every read, unlike the state: it is set while the app is open. */
export const held = () => localStorage.getItem("screens.hold") !== null;

/** Page data: the fixture, or the state's stand-in for it. */
export function data<T>(ready: T, empty: T): Promise<T> {
  if (state === "loading" || held()) return never();
  if (state === "error" || state === "offline") return fail();
  return Promise.resolve(state === "empty" ? empty : ready);
}

export const found = (id: string): Item => {
  const item = F.itemById(id);
  if (!item) throw new ApiError(404, NOT_THERE);
  return item;
};

export const ok = <T>(value: T) => Promise.resolve(value);
