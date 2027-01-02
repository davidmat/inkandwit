import { FetchError, publicFetch } from "@library/schema/fetch";
import { USER_AGENT } from "@library/schema/robot";
import { StageSkipped } from "./reasons";
import { unfetched } from "./what-came";

/** A file (captions, a PDF, audio, video) is given up on when nothing of it arrives for this long. */
const FILE_IDLE_MS = 60_000;

/**
 * And when it is not whole after this long, however steadily it comes (decision 1874). The queue's
 * consumer is stopped after fifteen minutes, and what it had of the file with it: each try would
 * begin at the first byte, and hold up the saves that came in the same batch.
 */
const FILE_TOTAL_MS = 12 * 60_000;

/**
 * Fetches a file from the internet on a public host, following redirects and checking each hop
 * (decision 709). An address that is not on a public host is skipped, not retried. The body fails
 * with a `FetchError` when it stops coming or takes too long.
 */
export async function fetchFile(
  url: string,
  limits: { idleMs?: number; totalMs?: number; fetch?: typeof fetch } = {},
): Promise<Response> {
  try {
    const { response } = await publicFetch(url, {
      headers: { "User-Agent": USER_AGENT },
      timeoutMs: limits.idleMs ?? FILE_IDLE_MS,
      deadline: "idle",
      totalMs: limits.totalMs ?? FILE_TOTAL_MS,
      ...(limits.fetch ? { fetch: limits.fetch } : {}),
    });
    return response;
  } catch (error) {
    if (error instanceof FetchError && (error.failure === "host" || error.failure === "address"))
      throw new StageSkipped(`${url} is not a file on a public host`);
    throw error instanceof FetchError ? unfetched(url, error) : error;
  }
}
