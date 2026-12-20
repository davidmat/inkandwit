/**
 * What a link pasted into Add is, before anything is saved (decision 851): a source Periodicals can
 * subscribe to, a page that names one, or a page. Asked of the connectors in `@library/sources`, so
 * nothing here names a kind of source. Nothing is kept and nothing is counted: the links are read,
 * answered and forgotten, and the save that follows reads its page as every save does.
 */
import type { LinkCheck } from "@library/schema";
import { recognise } from "@library/sources";
import { sourceIo } from "./periodicals";

/** A link that has not answered by then is answered as a page: Add must not wait on a slow site. */
export const CHECK_MS = 8_000;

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
      const io = sourceIo((input, init) => web(input, { ...init, signal: stop.signal }));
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
