import { FetchError, publicFetch } from "@library/schema/fetch";
import { USER_AGENT } from "@library/schema/robot";
import { StageSkipped } from "./media";

/**
 * A file (captions, a PDF, audio, video) is given up on when nothing of it arrives for this long:
 * a 240 MB episode from a slow server may take far longer in all, and is not cut off.
 */
const FILE_IDLE_MS = 60_000;

/**
 * Fetches a file from the internet on a public host, following redirects and checking each hop
 * (decision 709). An address that is not on a public host is skipped, not retried.
 */
export async function fetchFile(url: string): Promise<Response> {
  try {
    const { response } = await publicFetch(url, {
      headers: { "User-Agent": USER_AGENT },
      timeoutMs: FILE_IDLE_MS,
      deadline: "idle",
    });
    return response;
  } catch (error) {
    if (error instanceof FetchError && (error.failure === "host" || error.failure === "address"))
      throw new StageSkipped(`${url} is not a file on a public host`);
    throw error;
  }
}
