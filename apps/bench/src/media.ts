/**
 * Material a case needs besides text (docs/test-bench.md, "Datasets"): a paragraph read aloud by a
 * voice, a public recording, or an image. Each is made or fetched once and kept in R2 (`MEDIA`),
 * so every model hears and sees the same bytes. Material that cannot be had is `Unavailable`,
 * which leaves the case out of the scores rather than failing the model.
 */
import { FetchError, publicFetch, readCapped } from "@library/schema/fetch";
import type { DescribeCase, TranscribeCase } from "./cases";
import type { BenchConfig } from "./config";
import { type Media, Unavailable } from "./scoring";

const MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Text-to-speech replies come as bytes, a stream, a response or base64, depending on the model. */
export async function audioBytes(result: unknown): Promise<Uint8Array> {
  if (result instanceof Uint8Array) return result;
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (result instanceof ReadableStream)
    return new Uint8Array(await new Response(result).arrayBuffer());
  if (result instanceof Response) return new Uint8Array(await result.arrayBuffer());
  const base64 =
    typeof result === "string"
      ? result
      : typeof (result as { audio?: unknown })?.audio === "string"
        ? (result as { audio: string }).audio
        : null;
  if (base64 === null) throw new Error("the voice returned no audio");
  const binary = atob(base64);
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

/** A media file is fetched within this long, body included. */
const FETCH_TIMEOUT_MS = 120_000;

/** Who fetches the bench's media, as a site sees it. */
export const BENCH_AGENT =
  "LibraryBench/1.0 (model test bench; fetches each file once and keeps it)";

export async function fetchBytes(
  url: string,
  limit: number,
  kind: string,
): Promise<Response & { bytes: Uint8Array }> {
  let response: Response;
  try {
    ({ response } = await publicFetch(url, {
      // A Worker's fetch sends no User-Agent, and Wikimedia refuses a request without one: most
      // describe figures are on its servers (issue #141).
      headers: { Accept: `${kind}/*`, "User-Agent": BENCH_AGENT },
      timeoutMs: FETCH_TIMEOUT_MS,
    }));
  } catch (error) {
    throw new Unavailable(`could not fetch ${url}: ${String(error).slice(0, 120)}`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Unavailable(`${url} answered ${response.status}`);
  }
  let bytes: Uint8Array;
  try {
    bytes = await readCapped(response, limit);
  } catch (error) {
    if (error instanceof FetchError && error.failure === "size")
      throw new Unavailable(`${url} is larger than ${limit} bytes`);
    throw new Unavailable(`could not fetch ${url}: ${String(error).slice(0, 120)}`);
  }
  return Object.assign(response, { bytes });
}

/**
 * Media being made or fetched in this isolate, by its R2 key: the candidates of one case run side
 * by side, and on a cold cache each would otherwise make its own (paying for the voice again, and
 * hearing different bytes). The first makes it; the rest wait for it (#280).
 */
const making = new Map<string, Promise<unknown>>();

function once<T>(key: string, make: () => Promise<T>): Promise<T> {
  const pending = making.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const started = make().finally(() => making.delete(key));
  making.set(key, started);
  return started;
}

/**
 * Media for one run. `spent` adds what reading aloud cost (micro-euros) to the case that asked for
 * it; the bench pays for it, not the model.
 */
export function benchMedia(
  env: Pick<Env, "AI" | "MEDIA">,
  bench: BenchConfig,
  eurPerUsd: number,
  spent: (microEur: number) => void,
): Media {
  return {
    async audio(c: TranscribeCase): Promise<Uint8Array> {
      if ("url" in c) {
        const key = `recordings/${await sha256Hex(c.url)}`;
        return once(key, async () => {
          const kept = await env.MEDIA.get(key);
          if (kept) return new Uint8Array(await kept.arrayBuffer());
          const { bytes, headers } = await fetchBytes(c.url, MAX_BYTES, "audio");
          await env.MEDIA.put(key, bytes, {
            httpMetadata: { contentType: headers.get("content-type") ?? "audio/mpeg" },
          });
          return bytes;
        });
      }
      const voice = c.language === "es" ? bench.voices.es : bench.voices.en;
      const text = c.text;
      const key = `voices/${voice.model.replaceAll("/", "_")}/${voice.speaker}/${await sha256Hex(text)}.mp3`;
      // Only the case that made the recording pays for the voice, as soon as it is made: a failed
      // write to R2 does not lose the charge. `once` holds within one isolate; steps of a run in
      // two isolates may each make it once (decision 731).
      return once(key, async () => {
        const kept = await env.MEDIA.get(key);
        if (kept) return new Uint8Array(await kept.arrayBuffer());
        let read: Uint8Array;
        try {
          read = await audioBytes(
            await env.AI.run(
              voice.model as never,
              { text, speaker: voice.speaker, encoding: "mp3" } as never,
            ),
          );
        } catch (error) {
          throw new Unavailable(
            `the voice could not read the paragraph: ${String(error).slice(0, 160)}`,
          );
        }
        // Dollars per million characters, in micro-euros: characters × price × euros per dollar.
        spent(Math.round(text.length * bench.voices.price * eurPerUsd));
        await env.MEDIA.put(key, read, { httpMetadata: { contentType: "audio/mpeg" } });
        return read;
      });
    },

    async image(c: DescribeCase): Promise<{ mediaType: string; data: Uint8Array }> {
      const key = `images/${await sha256Hex(c.imageUrl)}`;
      return once(key, async () => {
        const kept = await env.MEDIA.get(key);
        if (kept)
          return {
            mediaType: kept.httpMetadata?.contentType ?? "image/jpeg",
            data: new Uint8Array(await kept.arrayBuffer()),
          };
        const { bytes, headers } = await fetchBytes(c.imageUrl, IMAGE_MAX_BYTES, "image");
        const mediaType = (headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
        if (!/^image\/(jpeg|png|webp|gif)$/.test(mediaType))
          throw new Unavailable(
            `${c.imageUrl} is ${mediaType || "of no stated type"}, not a raster image`,
          );
        await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: mediaType } });
        return { mediaType, data: bytes };
      });
    },
  };
}
