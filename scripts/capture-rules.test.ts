import { describe, expect, it } from "vitest";
import { parseCaptureList } from "./capture-corpus.ts";
import { parseFeedList } from "./capture-feeds.ts";
import {
  allowNavigation,
  checkAddress,
  checkSlug,
  fetchPublic,
  isInternalAddress,
  type Lookup,
} from "./capture-rules.ts";

/** Every name resolves to a public address, unless it is listed. */
const resolving =
  (internal: Record<string, string> = {}): Lookup =>
  async (host) => [{ address: internal[host] ?? "93.184.216.34" }];

describe("capture lists (#253)", () => {
  it("takes plain slugs and public web addresses", () => {
    expect(checkSlug("simon-willison-2024")).toBe("simon-willison-2024");
    expect(checkAddress("https://example.com/a").href).toBe("https://example.com/a");
    expect(parseFeedList("jvns blog https://jvns.ca/atom.xml")).toEqual([
      { slug: "jvns", category: "blog", url: "https://jvns.ca/atom.xml" },
    ]);
  });

  it("refuses a slug that leaves its corpus", () => {
    for (const slug of ["../apps", "a/b", "..", ".hidden", "UPPER"])
      expect(() => checkSlug(slug), slug).toThrow(/bad slug/);
    expect(() => parseCaptureList("../../apps/api article https://example.com/")).toThrow(
      /bad slug/,
    );
  });

  it("refuses addresses that are not named public web hosts", () => {
    for (const address of [
      "file:///etc/passwd",
      "http://169.254.169.254/latest/meta-data",
      "http://127.1/",
      "http://[::1]/",
      "http://localhost:8787/",
      "http://metadata.google.internal/",
      "http://intranet/",
    ])
      expect(() => checkAddress(address), address).toThrow();
    expect(() => parseFeedList("x blog http://10.0.0.1/feed")).toThrow(/public host/);
  });
});

describe("redirects in a capture (#253)", () => {
  const answering = (routes: Record<string, () => Response>, seen: string[]): typeof fetch =>
    (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      return routes[url]?.() ?? new Response("missing", { status: 404 });
    }) as typeof fetch;
  const to = (location: string) => () =>
    new Response(null, { status: 302, headers: { Location: location } });

  it("follows a relative redirect to a public page", async () => {
    const seen: string[] = [];
    const response = await fetchPublic(
      "https://a.example/feed",
      {},
      answering(
        { "https://a.example/feed": to("/rss"), "https://a.example/rss": () => new Response("ok") },
        seen,
      ),
      resolving(),
    );
    expect(await response.text()).toBe("ok");
    expect(seen).toEqual(["https://a.example/feed", "https://a.example/rss"]);
  });

  it("refuses a redirect to the metadata address without fetching it", async () => {
    const seen: string[] = [];
    await expect(
      fetchPublic(
        "https://a.example/feed",
        {},
        answering({ "https://a.example/feed": to("http://169.254.169.254/latest") }, seen),
        resolving(),
      ),
    ).rejects.toThrow(/public host/);
    expect(seen).toEqual(["https://a.example/feed"]);
  });

  it("stops after five redirects", async () => {
    await expect(
      fetchPublic(
        "https://a.example/",
        {},
        answering({ "https://a.example/": to("/") }, []),
        resolving(),
      ),
    ).rejects.toThrow(/too many redirects/);
  });

  it("lets the browser go only to public pages", async () => {
    const lookup = resolving({ "169-254-169-254.nip.io": "169.254.169.254" });
    expect(await allowNavigation("https://example.com/article", lookup)).toBe(true);
    expect(await allowNavigation("http://169.254.169.254/", lookup)).toBe(false);
    expect(await allowNavigation("http://localhost:3000/", lookup)).toBe(false);
    expect(await allowNavigation("http://169-254-169-254.nip.io/", lookup)).toBe(false);
  });

  it("refuses a public name that resolves to an internal address, without fetching it", async () => {
    const seen: string[] = [];
    const lookup = resolving({
      "169-254-169-254.nip.io": "169.254.169.254",
      "localtest.me": "127.0.0.1",
      "mapped.example": "::ffff:10.0.0.1",
      "v6.example": "fd00::1",
    });
    for (const address of [
      "http://169-254-169-254.nip.io/latest",
      "http://localtest.me/",
      "http://mapped.example/",
      "http://v6.example/",
    ])
      await expect(fetchPublic(address, {}, answering({}, seen), lookup), address).rejects.toThrow(
        /internal address/,
      );
    // A redirect to such a name is refused the same way.
    await expect(
      fetchPublic(
        "https://a.example/feed",
        {},
        answering({ "https://a.example/feed": to("http://localtest.me/") }, seen),
        lookup,
      ),
    ).rejects.toThrow(/internal address/);
    expect(seen).toEqual(["https://a.example/feed"]);
  });

  it("judges addresses as the metadata and private ranges are", () => {
    for (const address of [
      "169.254.169.254",
      "10.1.2.3",
      "127.0.0.1",
      "::1",
      "fe80::1",
      "::ffff:192.168.1.1",
    ])
      expect(isInternalAddress(address), address).toBe(true);
    for (const address of ["93.184.216.34", "2606:4700::1111"])
      expect(isInternalAddress(address), address).toBe(false);
  });
});
