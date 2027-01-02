import {
  anyCopy,
  transientXError,
  type XApi,
  XDayFull,
  XPostUnavailable,
  XReadInProgress,
  xCapture,
} from "../integrations/x-api";
import { xReader } from "../integrations/x-booking";
import { StageSkipped, TryLater } from "../reasons";

/** What an X post X does not show says, in the item's failure (#278). */
export const X_POST_UNAVAILABLE =
  "X does not show this post: it was deleted, its account is protected, or X withholds it. If you can see it on X, save it with the Chrome extension.";

/** What a save says while X limits us or is down (#1143). */
export const X_NO_ANSWER = "X did not answer just now. It is tried again by itself.";

/** What a save says once the day's posts are read (#1148): no number, and not whose it was. */
export const X_TOMORROW =
  "No more posts can be read from X today. It is tried again by itself within a day.";

/**
 * An X post's capture from the API, or null to read the address as a page. A post X answered it
 * does not have fails the save: its page is only X's error page (#278). Anything that passes is
 * thrown as what it says to the member, and the stage is tried again; the words of X's own are
 * for the log.
 *
 * With `held`, an item that has a text already and is at its last try takes any copy that is
 * kept instead: a link saved again never costs the member what they had (decision 1900).
 */
export async function xPostCapture(
  env: Env,
  api: XApi | null,
  url: string,
  userId: string,
  held = false,
): Promise<string | null> {
  try {
    return await xCapture(env.DB, api, url, { reader: xReader(env, userId) });
  } catch (error) {
    if (error instanceof XPostUnavailable) throw new StageSkipped(X_POST_UNAVAILABLE);
    const full = error instanceof XDayFull;
    if (!full && !transientXError(error) && !(error instanceof XReadInProgress)) throw error;
    console.warn("X gave no post for a save; it is tried again", error);
    const kept = held ? await anyCopy(env.DB, url) : null;
    if (kept) return kept;
    throw new TryLater(full ? X_TOMORROW : X_NO_ANSWER);
  }
}
