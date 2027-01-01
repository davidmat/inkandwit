import {
  transientXError,
  type XApi,
  XPostUnavailable,
  XReadInProgress,
  xCapture,
} from "../integrations/x-api";
import { xReader } from "../integrations/x-booking";
import { StageSkipped, TryLater } from "../reasons";

/** What an X post X does not show says, in the item's failure (#278). */
export const X_POST_UNAVAILABLE =
  "X does not show this post: it was deleted, its account is protected, or X withholds it. If you can see it on X, save it with the Chrome extension.";

/**
 * An X post's capture from the API, or null to read the address as a page. A post X answered it
 * does not have fails the save: its page is only X's error page (#278).
 */
export async function xPostCapture(
  env: Env,
  api: XApi | null,
  url: string,
  userId: string,
): Promise<string | null> {
  try {
    return await xCapture(env.DB, api, url, { reader: xReader(env, userId) });
  } catch (error) {
    if (error instanceof XPostUnavailable) throw new StageSkipped(X_POST_UNAVAILABLE);
    if (transientXError(error) || error instanceof XReadInProgress)
      throw new TryLater("X did not give this post just now. It is tried again by itself.");
    throw error;
  }
}
