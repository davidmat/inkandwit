/**
 * Fetching a recording to listen to, an item's own or one in its body (decisions 1891 and 1892).
 * What can be known from the answer's first line and headers is asked before anything is stored:
 * whether it is a recording at all, and whether the speech model can hear one of its kind and size.
 */
import { FetchError } from "@library/schema/fetch";
import { StageSkipped } from "./media";
import { fileName, passes, retryAfter, SAYS_NOTHING, TryLater, withHead } from "./what-came";

/** What an address answers with when it is no file to listen to: a page, or a playlist. */
const NOT_A_FILE = /^text\/|html|json|xml|mpegurl/i;
/** Answers that will be the same on the next try. */
export const REFUSED = new Set([401, 403, 404, 410, 451]);

const NOT_GIVEN = "its site does not give the file to the app";
export const TOO_LONG = "this recording is too long to be transcribed here";

/** Audio up to this size is sent whole when it cannot be split. */
const MAX_UNSPLIT_BYTES = 24 * 1024 * 1024;
/** Longest audio transcribed: about four hours at 128 kbit/s. */
export const MAX_AUDIO_BYTES = 240 * 1024 * 1024;

/** The names servers have for MP3 and for AAC without a container. */
const MP3 = /^audio\/(x-)?(mpeg|mpeg3|mpg|mp3)$/i;
const AAC = /^audio\/(x-)?(aac|aacp)$/i;

/** Whether the bytes of a file of this type can be cut anywhere and still decode. */
export const splittable = (type: string) => MP3.test(type) || AAC.test(type);

/** The most of a file of this type the speech model can be given, in one piece or in many. */
export const mostHeard = (type: string) => (splittable(type) ? MAX_AUDIO_BYTES : MAX_UNSPLIT_BYTES);

const ENDINGS: Record<string, string> = {
  mp3: "audio/mpeg",
  aac: "audio/aac",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

/** What a file is by its first bytes: an MP3's tag or first frame, an AAC frame, or a page. */
function typeOfBytes(head: Uint8Array): string | null {
  const start = new TextDecoder("latin1").decode(head.subarray(0, 64)).trimStart();
  if (start.startsWith("ID3")) return "audio/mpeg";
  const [first = 0, second = 0] = head;
  // Eleven bits set begin a frame; the layer's two bits are nought in AAC alone.
  if (first === 0xff && (second & 0xe0) === 0xe0)
    return (second & 0x06) === 0 ? "audio/aac" : "audio/mpeg";
  return /^(\u00ef\u00bb\u00bf)?\s*(<|#EXTM3U)/.test(start) ? "text/html" : null;
}

function typeOfName(name: string): string | null {
  const ending = /\.([a-z0-9]{2,4})$/i.exec(name)?.[1]?.toLowerCase();
  return (ending && ENDINGS[ending]) || null;
}

const pathOf = (address: string) => {
  try {
    return new URL(address).pathname;
  } catch {
    return "";
  }
};

/**
 * The recording at an address, whose body is still to be read and whose `Content-Type` says what
 * it is, or a `StageSkipped` in words for the member: the address gives no recording, or one that
 * cannot be heard. `limit` is the most of its body that may be read.
 */
export async function fetchRecording(
  address: string,
  fetchFile: (url: string) => Promise<Response>,
): Promise<{ response: Response; limit: number }> {
  let response: Response;
  try {
    response = await fetchFile(address);
  } catch (error) {
    if (error instanceof StageSkipped || (error instanceof FetchError && lasts(error)))
      throw new StageSkipped(NOT_GIVEN);
    throw error;
  }
  const refuse = async (error: Error): Promise<never> => {
    await response.body?.cancel().catch(() => {});
    throw error;
  };
  if (passes(response.status))
    return refuse(
      new TryLater("its site did not give the file to the app just now", retryAfter(response)),
    );
  let type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!response.ok || !response.body || NOT_A_FILE.test(type))
    return refuse(new StageSkipped(NOT_GIVEN));
  if (SAYS_NOTHING.test(type)) {
    const named = typeOfName(fileName(response) ?? "") ?? typeOfName(pathOf(address));
    const read = await withHead(response);
    response = read.response;
    type = typeOfBytes(read.head) ?? named ?? "application/octet-stream";
    if (NOT_A_FILE.test(type)) return refuse(new StageSkipped(NOT_GIVEN));
  }
  const limit = mostHeard(type);
  if (Number(response.headers.get("content-length")) > limit)
    return refuse(new StageSkipped(TOO_LONG));
  const named = new Response(response.body, response);
  named.headers.set("content-type", type);
  return { response: named, limit };
}

/** Whether an address that could not be fetched will be no different on the next try. */
const lasts = ({ failure }: FetchError) =>
  failure === "redirects" || failure === "host" || failure === "address";
