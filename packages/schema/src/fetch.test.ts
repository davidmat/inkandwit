import { describe, expect, it } from "vitest";
import { FetchError, isPublicHost, publicFetch, readCapped } from "./fetch";

/** A host name as a URL normalises it, which is what the fetchers check. */
const hostOf = (address: string) => new URL(address).hostname;

describe("isPublicHost (#248)", () => {
  it("allows public names and addresses", () => {
    for (const host of ["example.com", "0xproject.com", "93.184.216.34", "[2606:4700::6810:84e5]"])
      expect(isPublicHost(hostOf(`https://${host}/`)), host).toBe(true);
  });

  it("refuses internal names and private, loopback and link-local IPv4", () => {
    for (const host of [
      "localhost",
      "intranet",
      "db.internal",
      "printer.local",
      "10.0.0.1",
      "127.1",
      "0x7f000001",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.4",
      "100.64.0.1",
      "224.0.0.1",
    ])
      expect(isPublicHost(hostOf(`https://${host}/`)), host).toBe(false);
  });

  it("refuses IPv6 addresses that are internal or carry an internal IPv4 address", () => {
    for (const host of [
      "[::1]",
      "[::]",
      "[fd00::1]",
      "[fe80::1]",
      "[ff02::1]",
      "[::ffff:10.0.0.1]",
      "[::ffff:127.0.0.1]",
      "[::10.0.0.1]",
      "[64:ff9b::a00:1]",
      "[2002:a00:1::]",
      "[2002:7f00:1::1]",
    ])
      expect(isPublicHost(hostOf(`https://${host}/`)), host).toBe(false);
  });

  it("allows IPv6 forms that carry a public IPv4 address", () => {
    for (const host of ["[::ffff:93.184.216.34]", "[64:ff9b::5db8:d822]", "[2002:5db8:d822::]"])
      expect(isPublicHost(hostOf(`https://${host}/`)), host).toBe(true);
  });
});

describe("publicFetch (#248)", () => {
  const answering =
    (routes: Record<string, () => Response>, seen: string[] = []): typeof fetch =>
    async (input) => {
      const url = String(input);
      seen.push(url);
      const route = routes[url];
      return route ? route() : new Response("missing", { status: 404 });
    };

  it("asks before each hop, and ends with what that throws", async () => {
    const seen: string[] = [];
    const refused = new Error("not there");
    await expect(
      publicFetch("https://a.example/", {
        timeoutMs: 1000,
        before: async (url) => {
          if (url.hostname === "b.example") throw refused;
        },
        fetch: answering(
          {
            "https://a.example/": () =>
              new Response(null, { status: 302, headers: { Location: "https://b.example/" } }),
          },
          seen,
        ),
      }),
    ).rejects.toBe(refused);
    expect(seen).toEqual(["https://a.example/"]);
  });

  it("follows redirects by hand and answers with the last address", async () => {
    const seen: string[] = [];
    const { response, url } = await publicFetch("https://a.example/", {
      timeoutMs: 1000,
      fetch: answering(
        {
          "https://a.example/": () =>
            new Response(null, { status: 301, headers: { Location: "/b" } }),
          "https://a.example/b": () => new Response("here"),
        },
        seen,
      ),
    });
    expect(await response.text()).toBe("here");
    expect(url.href).toBe("https://a.example/b");
    expect(seen).toEqual(["https://a.example/", "https://a.example/b"]);
  });

  it("refuses a redirect to a private address without fetching it", async () => {
    const seen: string[] = [];
    const fetching = publicFetch("https://a.example/", {
      timeoutMs: 1000,
      fetch: answering(
        {
          "https://a.example/": () =>
            new Response(null, {
              status: 302,
              headers: { Location: "http://169.254.169.254/latest/meta-data" },
            }),
        },
        seen,
      ),
    });
    await expect(fetching).rejects.toMatchObject({ failure: "host" });
    expect(seen).toEqual(["https://a.example/"]);
  });

  it("stops after five redirects", async () => {
    const loop = () => new Response(null, { status: 302, headers: { Location: "/" } });
    await expect(
      publicFetch("https://a.example/", {
        timeoutMs: 1000,
        fetch: answering({ "https://a.example/": loop }),
      }),
    ).rejects.toMatchObject({ failure: "redirects" });
  });

  it("gives up when the server does not answer in time", async () => {
    const never: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      );
    await expect(
      publicFetch("https://a.example/", { timeoutMs: 20, fetch: never }),
    ).rejects.toMatchObject({ failure: "timeout" });
  });

  it("with an idle deadline, lets a slow body that keeps coming finish, and stops one that stalls", async () => {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    // Five parts 30 ms apart: 150 ms in all, never 50 ms without a part.
    const trickle = (stallAfter: number | null): typeof fetch =>
      (async (_input: unknown, init?: RequestInit) =>
        new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
              for (let i = 0; i < 5; i++) {
                if (stallAfter === i) return;
                await pause(30);
                controller.enqueue(new Uint8Array([i]));
              }
              controller.close();
            },
          }),
        )) as typeof fetch;
    const steady = await publicFetch("https://a.example/", {
      timeoutMs: 50,
      deadline: "idle",
      fetch: trickle(null),
    });
    expect([...(await readCapped(steady.response, 100))]).toEqual([0, 1, 2, 3, 4]);
    const stalled = await publicFetch("https://a.example/", {
      timeoutMs: 50,
      deadline: "idle",
      fetch: trickle(2),
    });
    await expect(readCapped(stalled.response, 100)).rejects.toMatchObject({ failure: "timeout" });
  });
});

describe("readCapped (#248)", () => {
  /** A body sent in chunks with no Content-Length, as a chunked response is. */
  function chunked(chunks: number, size: number): { response: Response; pulled: () => number } {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled === chunks) return controller.close();
        pulled++;
        controller.enqueue(new Uint8Array(size));
      },
    });
    return { response: new Response(body), pulled: () => pulled };
  }

  it("reads a body within the limit", async () => {
    const { response } = chunked(4, 10);
    expect((await readCapped(response, 100)).byteLength).toBe(40);
  });

  it("stops reading a body without a length once it passes the limit", async () => {
    const { response, pulled } = chunked(1000, 1000);
    await expect(readCapped(response, 5000)).rejects.toBeInstanceOf(FetchError);
    expect(pulled()).toBeLessThan(10);
  });

  it("says that the server was lost when the connection is cut on the way", async () => {
    const cut = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.error(new TypeError("Network connection lost.")),
    });
    await expect(readCapped(new Response(cut), 100)).rejects.toMatchObject({
      failure: "unreachable",
    });
  });

  it("refuses a declared length over the limit without reading", async () => {
    const { response, pulled } = chunked(1000, 1000);
    const declared = new Response(response.body, { headers: { "Content-Length": "1000000" } });
    await expect(readCapped(declared, 5000)).rejects.toMatchObject({ failure: "size" });
    expect(pulled()).toBeLessThanOrEqual(1);
  });
});
