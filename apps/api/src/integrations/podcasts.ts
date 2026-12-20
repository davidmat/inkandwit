/**
 * The podcast directory (the integrations gateway, decision 852): a link to an episode on Apple
 * Podcasts is a page that plays nothing a plain fetch can find, so the episode is looked up in
 * Apple's public directory (the iTunes Search API's lookup), and its audio file, title, show and
 * notes are written as a page of their own. The pipeline then keeps it as any episode page:
 * an audio item with its player and its transcript. The one place Apple's directory is called.
 */
import { publicFetch, readTextCapped } from "@library/schema/fetch";
import { episodeHtml } from "../episode-page";
import { failureOfStatus, integrationOn, recordCall } from "./gateway";

/** Apple's directory, which answers without a key. */
export const DIRECTORY = "https://itunes.apple.com/lookup";
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;
/** The newest episodes the directory gives for a show; an older one is looked up by its own id. */
const EPISODES = 200;

/** An Apple Podcasts episode's show and episode ids, from its address; null for anything else. */
export function appleEpisode(url: string): { show: string; episode: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== "podcasts.apple.com" && parsed.hostname !== "itunes.apple.com")
    return null;
  const show = /\/id(\d{1,20})(?:\/|$)/.exec(parsed.pathname)?.[1];
  const episode = parsed.searchParams.get("i");
  return show && episode && /^\d{1,20}$/.test(episode) ? { show, episode } : null;
}

/** One episode as the directory describes it (the fields used here). */
export interface DirectoryEpisode {
  wrapperType?: string;
  kind?: string;
  trackId?: number;
  trackName?: string;
  collectionName?: string;
  artistName?: string;
  episodeUrl?: string;
  description?: string;
  shortDescription?: string;
  releaseDate?: string;
  artworkUrl600?: string;
  trackTimeMillis?: number;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The page of an Apple Podcasts episode, written from the directory; null when the address is not
 * one, the directory is switched off or does not know the episode, or it could not be asked. The
 * caller then reads the address as a page, as before.
 */
export async function podcastCapture(
  db: D1Database,
  url: string,
  fetchImpl: Fetch = (input, init) => fetch(input, init),
): Promise<string | null> {
  const target = appleEpisode(url);
  if (!target) return null;
  if (!(await integrationOn(db, "podcasts"))) return null;
  // The episode by its own id first; a show's newest episodes when the directory does not answer
  // an episode's id by itself.
  for (const query of [
    `id=${target.episode}&entity=podcastEpisode`,
    `id=${target.show}&entity=podcastEpisode&limit=${EPISODES}`,
  ]) {
    const found = await lookUp(db, `${DIRECTORY}?${query}`, fetchImpl);
    const episode = found?.find(
      (r) => r.wrapperType === "podcastEpisode" && String(r.trackId) === target.episode,
    );
    if (episode?.episodeUrl) return episodePage(episode, url);
  }
  return null;
}

/** One lookup, through the switch's record; null when it failed. */
async function lookUp(
  db: D1Database,
  address: string,
  fetchImpl: Fetch,
): Promise<DirectoryEpisode[] | null> {
  const started = Date.now();
  try {
    const { response } = await publicFetch(address, {
      headers: { Accept: "application/json" },
      timeoutMs: TIMEOUT_MS,
      fetch: fetchImpl as typeof fetch,
    });
    const failure = failureOfStatus(response.status);
    await recordCall(db, "podcasts", Date.now() - started, failure);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const body = JSON.parse(await readTextCapped(response, MAX_BYTES)) as {
      results?: DirectoryEpisode[];
    };
    return Array.isArray(body.results) ? body.results : [];
  } catch {
    await recordCall(db, "podcasts", Date.now() - started, "unreachable");
    return null;
  }
}

/** An episode as a page, from the directory's description of it. */
export function episodePage(episode: DirectoryEpisode, url: string): string {
  return episodeHtml(
    {
      title: episode.trackName ?? null,
      show: episode.collectionName ?? null,
      author: episode.artistName ?? null,
      audio: episode.episodeUrl ?? "",
      image: episode.artworkUrl600 ?? null,
      published: episode.releaseDate ?? null,
      notes: episode.description ?? episode.shortDescription ?? null,
    },
    url,
  );
}
