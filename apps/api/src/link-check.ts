/**
 * What a link pasted into Add is, before anything is saved (decision 851): a source Periodicals can
 * subscribe to, a page that names one, or a page. Asked of the connectors in `@library/sources`, so
 * nothing here names a kind of source. Nothing is kept and nothing is counted: the links are read,
 * answered and forgotten, and the save that follows reads its page as every save does.
 */
import type { LinkCheck } from "@library/schema";
import { type Connector, type Discovery, recognise, type SourceIo } from "@library/sources";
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

/**
 * Checks the links side by side; one that fails or is slow is a page with no source. A link's
 * reads share one signal, aborted when its time is up, so a slow site keeps no fetch open.
 */
export async function checkLinks(urls: string[]): Promise<LinkCheck[]> {
  return Promise.all(
    urls.map(async (url): Promise<LinkCheck> => {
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
        const found = await Promise.race([recognise(url, io).catch(() => null), late]);
        return { url, source: found };
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
    }),
  );
}

/**
 * The sources an address leads to, before anything is subscribed to (decision 1010). When the time
 * is up its reads are aborted and it answers with what was found by then.
 */
export async function discoverSources(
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
    const { found, problem } = (await connector.discover?.(settings, io)) ?? {
      found: [],
      problem: null,
    };
    // Cut short with nothing to show is not "there is no feed": the site may only be slow today.
    const cut = stop.signal.aborted && found.length === 0;
    return { found, problem: problem ?? (cut ? "The site took too long to answer." : null) };
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
