/**
 * Rules for the capture lists (corpus/capture.txt, feed-corpus/capture.txt), whose lines come
 * from pull requests (#253, decision 711): a slug names one folder inside its corpus, and an
 * address is a named public web host. IP literals and internal names are refused outright, since
 * no corpus page is served from one and the runner can reach its cloud's metadata address.
 */

/** A corpus folder name: lower-case letters, digits and dashes. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;

export function checkSlug(slug: string): string {
  if (!SLUG.test(slug)) throw new Error(`bad slug: ${slug}`);
  return slug;
}

/** Throws unless the address is http(s) on a named host that is not internal. */
export function checkAddress(address: string | URL): URL {
  const url = new URL(address);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(`not a web address: ${url.href}`);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    host.startsWith("[") ||
    /^[\d.]+$/.test(host) ||
    !host.includes(".") ||
    /(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host)
  )
    throw new Error(`not a public host: ${url.hostname}`);
  return url;
}

/** Fetches an address, following up to five redirects by hand and checking every hop. */
export async function fetchPublic(
  address: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  let url = checkAddress(address);
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetchImpl(url, { ...init, redirect: "manual" });
    const location =
      response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (!location) return response;
    await response.body?.cancel();
    url = checkAddress(new URL(location, url));
  }
  throw new Error("too many redirects");
}

/** Lets the browser go to a page only on a public host (`capture-corpus.ts`'s route guard). */
export function allowNavigation(address: string): boolean {
  try {
    checkAddress(address);
    return true;
  } catch {
    return false;
  }
}
