/**
 * Fetching addresses that someone else chose (a saved page, a feed, a caption track, an image):
 * only public hosts, redirects followed by hand so every hop is checked, a deadline, and bodies
 * read up to a limit without buffering more (decision 709). Shared by the API Worker, the
 * Feed connectors and the bench.
 */

/** Why a fetch was refused or failed. */
export type FetchFailure =
  | "address"
  | "host"
  | "redirects"
  | "timeout"
  | "unreachable"
  | "size"
  | "slow";

export class FetchError extends Error {
  constructor(
    message: string,
    readonly failure: FetchFailure,
    /** What the platform said, for a server that could not be reached. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = "FetchError";
  }
}

/** At most this many redirects are followed. */
export const MAX_REDIRECTS = 5;

/**
 * Whether a host name may be fetched: not a loopback, private, link-local, multicast or otherwise
 * internal address, an IPv6 address that carries one of those, or a name that only resolves
 * inside a network.
 */
export function isPublicHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!host || host === "localhost" || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host))
    return false;
  if (!host.includes(".") && !host.includes(":")) return false;
  if (host.includes(":")) return isPublicV6(host);
  // A URL already writes hex, octal and shorthand IPv4 forms as dotted quads.
  if (/^[\d.]+$/.test(host)) return isPublicV4(host);
  return true;
}

function isPublicV4(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  // Shorthand forms (`127.1`, a bare number, hex) are not addresses a page links to.
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && Number(v4[3]) < 8) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

function isPublicV6(host: string): boolean {
  const groups = v6Groups(host);
  if (!groups) return false;
  const [g0, g1, g2, , , g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const embedded = `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`;
  const zeroUpTo = (n: number) => groups.slice(0, n).every((g) => g === 0);
  // :: and ::1
  if (zeroUpTo(7) && g7 <= 1) return false;
  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96): judged by the IPv4 address inside.
  if (zeroUpTo(5) && (g5 === 0xffff || g5 === 0)) return isPublicV4(embedded);
  // NAT64 (64:ff9b::/96): the IPv4 address inside.
  if (g0 === 0x64 && g1 === 0xff9b && groups.slice(2, 6).every((g) => g === 0))
    return isPublicV4(embedded);
  // 6to4 (2002::/16): the IPv4 address in the next 32 bits.
  if (g0 === 0x2002) return isPublicV4(`${g1 >> 8}.${g1 & 255}.${g2 >> 8}.${g2 & 255}`);
  // Unique local (fc00::/7), link-local (fe80::/10), site-local (fec0::/10), multicast (ff00::/8).
  if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0)
    return false;
  if ((g0 & 0xff00) === 0xff00) return false;
  return true;
}

/** The eight 16-bit groups of an IPv6 address (with an IPv4 tail allowed), or null. */
function v6Groups(host: string): number[] | null {
  let text = host.split("%")[0] as string;
  const tail = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((n) => n > 255)) return null;
    text = `${text.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const part = (s: string | undefined) => (s ? s.split(":") : []);
  const head = part(halves[0]);
  const rest = part(halves[1]);
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => Number.parseInt(g, 16));
}

export interface PublicFetchOptions {
  headers?: HeadersInit;
  /** With `deadline` "total" (the default), the whole fetch, body included, is aborted after this
   * long; with "idle", it is aborted when nothing arrives for this long. */
  timeoutMs: number;
  /**
   * "idle" is for large files from slow servers: the wait is counted afresh for the answer to each
   * hop and for every part of the body, so a long download that keeps coming is cut off only by
   * `totalMs`.
   */
  deadline?: "total" | "idle";
  /** With "idle", the longest the whole may take however steadily it comes: past it, the body fails with "slow". */
  totalMs?: number;
  /** Asked before each hop's request, the first one too: what it throws ends the fetch as it is. */
  before?: (url: URL) => Promise<void>;
  /** Tests answer with their own fetch. */
  fetch?: typeof fetch;
}

/**
 * Fetches a web address on a public host, following up to `MAX_REDIRECTS` redirects by hand and
 * checking every hop. Returns the final response (any status) and its address; a redirect's own
 * body is cancelled. `moved` is true when every redirect on the way said that the address moved
 * for good (301 or 308), so the final address may take the place of the one asked for.
 */
export async function publicFetch(
  address: string | URL,
  options: PublicFetchOptions,
): Promise<{ response: Response; url: URL; moved: boolean }> {
  const fetchImpl = options.fetch ?? fetch;
  const idle =
    options.deadline === "idle" ? idleDeadline(options.timeoutMs, options.totalMs) : null;
  const signal = idle?.signal ?? AbortSignal.timeout(options.timeoutMs);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new FetchError("the address is not valid", "address");
  }
  let permanent = true;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new FetchError("the address is not on the web", "address");
    if (!isPublicHost(url.hostname))
      throw new FetchError("the address is not on a public host", "host");
    await options.before?.(url);
    let response: Response;
    idle?.arm();
    try {
      response = await fetchImpl(url.href, {
        ...(options.headers ? { headers: options.headers } : {}),
        redirect: "manual",
        signal,
      });
    } catch (error) {
      throw (error as Error)?.name === "TimeoutError"
        ? new FetchError("the server took too long to answer", "timeout")
        : new FetchError(
            "the server could not be reached",
            "unreachable",
            String((error as Error)?.message ?? error).slice(0, 120),
          );
    }
    const location =
      response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (!location)
      return {
        response: idle ? idle.watch(response) : response,
        url,
        moved: hop > 0 && permanent,
      };
    if (response.status !== 301 && response.status !== 308) permanent = false;
    await response.body?.cancel().catch(() => {});
    try {
      url = new URL(location, url);
    } catch {
      throw new FetchError("the server redirected to an address that is not valid", "address");
    }
  }
  throw new FetchError("the address redirects too often", "redirects");
}

/** An abort signal that fires when `arm` is not called again within `ms`, or once `totalMs` are over. */
function idleDeadline(ms: number, totalMs = Number.POSITIVE_INFINITY) {
  const controller = new AbortController();
  const end = Date.now() + totalMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new DOMException("nothing arrived in time", "TimeoutError")),
      ms,
    );
  };
  return {
    signal: controller.signal,
    arm,
    /** The response, with its body arming the deadline again at every part, and clearing it at the end. */
    watch(response: Response): Response {
      if (!response.body) {
        clearTimeout(timer);
        return response;
      }
      arm();
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, out) {
            // Looked at as it comes: the error is then this one, and not what an abort becomes.
            if (Date.now() > end) throw new FetchError("the file came too slowly", "slow");
            arm();
            out.enqueue(chunk);
          },
          flush() {
            clearTimeout(timer);
          },
        }),
      );
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    },
  };
}

/**
 * A response's body, read until it ends; past `limit` bytes the rest is cancelled and a
 * `FetchError` ("size") is thrown, so no more than the limit is ever held.
 */
export async function readCapped(response: Response, limit: number): Promise<Uint8Array> {
  const tooLarge = () => new FetchError(`the response is larger than ${limit} bytes`, "size");
  if (Number(response.headers.get("content-length") ?? 0) > limit) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  const { bytes, whole } = await readUpTo(response, () => limit);
  if (!whole) throw tooLarge();
  return bytes;
}

/**
 * The start of a response's body: all of it, or its first `limit` bytes, with the rest cancelled
 * and `whole` false. The limit is asked for once, with the first bytes that hold anything.
 */
export async function readUpTo(
  response: Response,
  limitOf: (start: Uint8Array) => number,
): Promise<{ bytes: Uint8Array; whole: boolean }> {
  if (!response.body) return { bytes: new Uint8Array(0), whole: true };
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  let limit: number | null = null;
  let whole = true;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (error) {
      if (error instanceof FetchError) throw error;
      throw (error as Error)?.name === "TimeoutError"
        ? new FetchError("the server took too long to answer", "timeout")
        : // The connection was cut before the body was whole.
          new FetchError(
            "the server could not be reached",
            "unreachable",
            String((error as Error)?.message ?? error).slice(0, 120),
          );
    }
    if (chunk.done) break;
    if (!chunk.value.byteLength) continue;
    limit ??= limitOf(chunk.value);
    const room = limit - size;
    parts.push(chunk.value.byteLength > room ? chunk.value.subarray(0, room) : chunk.value);
    size += Math.min(chunk.value.byteLength, room);
    if (chunk.value.byteLength > room) {
      whole = false;
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return { bytes, whole };
}

/** A response's body as UTF-8 text, read up to `limit` bytes (see `readCapped`). */
export async function readTextCapped(response: Response, limit: number): Promise<string> {
  return new TextDecoder().decode(await readCapped(response, limit));
}

/**
 * Bytes from the web as text. A byte order mark says what they are; else bytes that are UTF-8
 * throughout are UTF-8, whatever anybody says of them, since text in another charset hardly ever
 * is; else the first of the named charsets that is not UTF-8 (the server's, then the document's
 * own), and at last UTF-8 with its wrong bytes replaced.
 */
export function decodeBytes(bytes: Uint8Array, named: (string | null | undefined)[]): string {
  const [a, b, c, d] = bytes;
  const utf16 =
    (a === 0xff && b === 0xfe) || (a === 0x3c && b === 0 && c !== 0 && d === 0)
      ? "utf-16le"
      : (a === 0xfe && b === 0xff) || (a === 0 && b === 0x3c && c === 0 && d !== 0)
        ? "utf-16be"
        : null;
  if (utf16) return new TextDecoder(utf16).decode(bytes);
  const others = named.filter((n): n is string => Boolean(n) && !/^utf-?(?:8|16)/i.test(n ?? ""));
  // Written in plain bytes alone, so it would pass for UTF-8.
  const escaped = others.find((n) => /^(?:iso-2022-|hz)/i.test(n));
  if (!escaped) {
    try {
      // As a stream, so that a character cut in two at the end is no wrong byte.
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes, {
        stream: true,
      });
    } catch {
      // Not UTF-8.
    }
  }
  for (const charset of escaped ? [escaped] : others) {
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      // A name nobody knows, or that this platform does not.
    }
  }
  return new TextDecoder().decode(bytes);
}

/**
 * A page's bytes as text, in the character set it is written in: what its bytes show, then what
 * the answer's `Content-Type` says, then the page's own `<meta>` or XML declaration.
 */
export function decodePage(bytes: Uint8Array | ArrayBuffer, contentType: string | null): string {
  const read = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // A browser looks for the page's own word in its first kilobyte; a few more cost nothing.
  const head = new TextDecoder("latin1").decode(read.subarray(0, 4096));
  return decodeBytes(read, [
    /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1],
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1],
    /^\s*<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head)?.[1],
  ]);
}
