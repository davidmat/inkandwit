/**
 * Rules for the capture lists (corpus/capture.txt, feed-corpus/capture.txt), whose lines come
 * from pull requests (#253, decision 711): a slug names one folder inside its corpus, and an
 * address is a named public web host. IP literals and internal names are refused outright, since
 * no corpus page is served from one and the runner can reach its cloud's metadata address, and a
 * name is looked up before each fetch and refused when it points at an internal address.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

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

/** Addresses a capture must never reach: private, loopback, link-local, metadata and the like. */
const INTERNAL = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  INTERNAL.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 127],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96],
  ["2002::", 16],
] as const)
  INTERNAL.addSubnet(net, bits, "ipv6");

/** Whether an IP address is one a capture must not reach (IPv4-mapped IPv6 judged as IPv4). */
export function isInternalAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return INTERNAL.check(mapped, "ipv4");
  const family = isIP(address);
  if (family === 0) return true;
  return INTERNAL.check(address, family === 4 ? "ipv4" : "ipv6");
}

export type Lookup = (host: string) => Promise<{ address: string }[]>;
const systemLookup: Lookup = (host) => dnsLookup(host, { all: true, verbatim: true });

/**
 * Throws unless the host's name resolves only to public addresses: a public name such as
 * `169-254-169-254.nip.io` that points at the metadata address is refused. The check is made just
 * before the fetch, which resolves the name again; a name whose answer changes in between (DNS
 * rebinding) is not caught (decision 711).
 */
export async function checkResolves(url: URL, lookup: Lookup = systemLookup): Promise<void> {
  const answers = await lookup(url.hostname);
  if (!answers.length || answers.some((a) => isInternalAddress(a.address)))
    throw new Error(`not a public host: ${url.hostname} resolves to an internal address`);
}

/** Fetches an address, following up to five redirects by hand and checking every hop. */
export async function fetchPublic(
  address: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
  lookup: Lookup = systemLookup,
): Promise<Response> {
  let url = checkAddress(address);
  for (let hop = 0; hop <= 5; hop++) {
    await checkResolves(url, lookup);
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
export async function allowNavigation(
  address: string,
  lookup: Lookup = systemLookup,
): Promise<boolean> {
  try {
    await checkResolves(checkAddress(address), lookup);
    return true;
  } catch {
    return false;
  }
}
