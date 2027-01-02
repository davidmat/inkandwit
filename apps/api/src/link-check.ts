/**
 * What a link pasted into Add is, before anything is saved (decision 851): a source Feeds can
 * subscribe to, a page that names one, or a page. Asked of the connectors in `@library/sources`, so
 * nothing here names a kind of source. Nothing is kept and nothing is counted: the links are read,
 * answered and forgotten, and the save that follows reads its page as every save does.
 */
import type { LinkCheck } from "@library/schema";
import { type Connector, type Discovery, recognise, type SourceIo } from "@library/sources";
import { podcastFeed } from "./integrations/podcasts";
import { xHasMore } from "./integrations/x-compliance";
import type { Library } from "./library";
import { now } from "./util";

/** A link that has not answered by then is answered as a page: Add must not wait on a slow site. */
export const CHECK_MS = 8_000;

/**
 * How long a look for a site's sources may take (decision 1010): several addresses are read, a few
 * at a time, and the owner waits for the answer.
 */
export const DISCOVER_MS = 20_000;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
let web: Fetch = (input, init) => fetch(input, init);
/** Tests answer the links with a stand-in for the web. */
export function useLinkWeb(fetchImpl: Fetch | null) {
  web = fetchImpl ?? ((input, init) => fetch(input, init));
}

/** Links read at the same time: each may hold half a megabyte of its page. */
const AT_ONCE = 4;

/**
 * Checks the links a few side by side; one that fails or is slow is a page with no source. A link's
 * reads share one signal, aborted when its time is up, so a slow site keeps no fetch open.
 */
export async function checkLinks(db: D1Database, urls: string[]): Promise<LinkCheck[]> {
  const answers: LinkCheck[] = urls.map((url) => ({ url, source: null }));
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const i = next++;
      const url = urls[i] as string;
      const stop = new AbortController();
      const io: SourceIo = {
        now: now(),
        fetch: (input, init) => web(input, { ...init, signal: stop.signal }),
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          stop.abort();
          resolve(null);
        }, CHECK_MS);
      });
      try {
        const look = async () => {
          // A podcast app's address of a show leads to the show's own feed. It stays a page too,
          // so an episode can still be saved.
          const feed = await podcastFeed(db, url, io.fetch);
          const own = feed && (await recognise(feed, io));
          return own ? { ...own, self: false } : recognise(url, io);
        };
        answers[i] = { url, source: await Promise.race([look().catch(() => null), late]) };
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return answers;
}

/**
 * The member's own item for a page they keep already, or null (#881). One that a save would read
 * again (a page that failed, an X thread that is not whole) is not called kept: saving it does
 * something, so Add goes on offering that.
 */
export async function keptAs(
  db: D1Database,
  library: Library,
  url: string,
): Promise<LinkCheck["kept"] | null> {
  const known = await library.savedPage(url, false);
  if (known?.action !== "same") return null;
  if (known.fetched && (await xHasMore(db, library.userId, known.item.id, url))) return null;
  const { id, title, shelf } = known.item;
  return { id, title, shelf };
}

/**
 * The sources an address leads to, before anything is subscribed to (decision 1010). When the time
 * is up its reads are aborted and it answers with what was found by then.
 */
export async function discoverSources(
  db: D1Database,
  connector: Connector,
  settings: Record<string, string>,
): Promise<Discovery> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), DISCOVER_MS);
  const io: SourceIo = {
    now: now(),
    fetch: (input, init) =>
      web(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal,
      }),
  };
  try {
    const none: Discovery = { found: [], problem: null };
    const look = async (of: Record<string, string>) => (await connector.discover?.(of, io)) ?? none;
    // A podcast app's address of a show is looked up first: its page names no feed.
    const makes = connector.makes;
    const show = makes && (await podcastFeed(db, makes.page(settings), io.fetch));
    const own = show ? await look(makes.settings(show)) : none;
    const { found, problem } = own.found.length ? own : await look(settings);
    // Cut short with nothing to show is not "there is no feed": the site may only be slow today.
    const cut = stop.signal.aborted && found.length === 0;
    return { found, problem: problem ?? (cut ? "The site took too long to answer." : null) };
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
