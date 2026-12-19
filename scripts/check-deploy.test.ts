import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  ATTEMPTS,
  check,
  checkInBrowser,
  checkPortalDoor,
  RETRY_DELAY_MS,
} from "./check-deploy.ts";

function site(
  apiCommit: string,
  webCommit: string,
  mcpCommit = apiCommit,
  benchCommit = apiCommit,
  siteCommit = webCommit,
) {
  return async (input: string | URL | Request) => {
    if (String(input) === "https://landing.test" || String(input) === "https://stage.landing.test")
      return new Response(`<meta name="library-commit" content="${siteCommit}" />`, {
        headers: String(input).includes("stage.") ? { "x-robots-tag": "noindex" } : {},
      });
    if (String(input) === "https://stage.unhidden.test")
      return new Response(`<meta name="library-commit" content="${siteCommit}" />`);
    if (String(input) === "https://bench.test/health")
      return Response.json({ ok: true, commit: benchCommit });
    if (String(input) === "https://mcp.test/health")
      return Response.json({ status: "ok", commit: mcpCommit });
    if (String(input).endsWith("/health"))
      return Response.json({ status: "ok", commit: apiCommit });
    return new Response(`<meta name="library-commit" content="${webCommit}" />`);
  };
}

describe("check", () => {
  it("passes when the API and the web page carry the commit", async () => {
    await expect(
      check("https://api.test", "https://web.test", "abc", site("abc", "abc")),
    ).resolves.toBeUndefined();
  });

  it("fails when the API runs another commit", async () => {
    await expect(
      check("https://api.test", "https://web.test", "abc", site("old", "abc")),
    ).rejects.toThrow(/reports commit old/);
  });

  it("fails when the web page is stale", async () => {
    await expect(
      check("https://api.test", "https://web.test", "abc", site("abc", "old")),
    ).rejects.toThrow(/serves commit old/);
  });
});

describe("check with the MCP Worker", () => {
  it("passes when it carries the commit too", async () => {
    await expect(
      check("https://api.test", "https://web.test", "abc", site("abc", "abc"), "https://mcp.test"),
    ).resolves.toBeUndefined();
  });

  it("fails when it runs another commit", async () => {
    await expect(
      check(
        "https://api.test",
        "https://web.test",
        "abc",
        site("abc", "abc", "old"),
        "https://mcp.test",
      ),
    ).rejects.toThrow(/MCP Worker reports commit old/);
  });
});

describe("check with the model test bench", () => {
  it("fails when it runs another commit", async () => {
    await expect(
      check(
        "https://api.test",
        "https://web.test",
        "abc",
        site("abc", "abc", "abc", "old"),
        "https://mcp.test",
        "https://bench.test",
      ),
    ).rejects.toThrow(/Model test bench reports commit old/);
  });
});

describe("check with the landing page", () => {
  const urls = ["https://api.test", "https://web.test", "abc"] as const;
  const rest = ["https://mcp.test", "https://bench.test", "https://landing.test"] as const;

  it("passes when it carries the commit too", async () => {
    await expect(check(...urls, site("abc", "abc"), ...rest)).resolves.toBeUndefined();
  });

  it("fails when it is stale", async () => {
    await expect(check(...urls, site("abc", "abc", "abc", "abc", "old"), ...rest)).rejects.toThrow(
      /Landing page serves commit old/,
    );
  });
  it("passes when staging's copy says noindex", async () => {
    await expect(
      check(...urls, site("abc", "abc"), rest[0], rest[1], "https://stage.landing.test"),
    ).resolves.toBeUndefined();
  });

  it("fails when staging's copy can be indexed", async () => {
    await expect(
      check(...urls, site("abc", "abc"), rest[0], rest[1], "https://stage.unhidden.test"),
    ).rejects.toThrow(/X-Robots-Tag/);
  });
});

describe("check with the admin portal", () => {
  const CSP = "default-src 'none'; style-src 'self'; frame-ancestors 'none'";
  type Door = { page?: Response; post?: Response; commit?: string };
  /** The other Workers at `abc`, and a portal that answers a visitor with no session as told. */
  const withPortal = (door: Door = {}) => {
    const others = site("abc", "abc");
    return async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname !== "admin.test") return others(input);
      if (url.pathname === "/health")
        return Response.json({ ok: true, commit: door.commit ?? "abc" });
      if (init?.method === "POST")
        return (
          door.post ??
          new Response("Cross-site request refused.", {
            status: 403,
            headers: { "content-security-policy": CSP },
          })
        );
      return (
        door.page ??
        new Response("Sign in again.", { status: 401, headers: { "content-security-policy": CSP } })
      );
    };
  };
  const all = [
    "https://mcp.test",
    "https://bench.test",
    "https://landing.test",
    "https://admin.test",
  ] as const;
  const run = (door?: Door) =>
    check("https://api.test", "https://web.test", "abc", withPortal(door), ...all);

  it("passes when it carries the commit and its door is shut", async () => {
    await expect(run()).resolves.toBeUndefined();
  });

  it("fails when it runs another commit", async () => {
    await expect(run({ commit: "old" })).rejects.toThrow(/Admin portal reports commit old/);
  });

  it("passes when the portal sends a client that says nothing of itself to sign in", async () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { location: "/sign-in", "content-security-policy": CSP },
    });
    await expect(run({ page: redirect })).resolves.toBeUndefined();
  });

  it("fails when a visitor with no session is shown a page", async () => {
    await expect(
      run({
        page: new Response("<h1>Members</h1>", { headers: { "content-security-policy": CSP } }),
      }),
    ).rejects.toThrow(/answered 200 to a request with no session/);
  });

  it("fails when the redirect leads anywhere but its own sign-in", async () => {
    const elsewhere = new Response(null, {
      status: 302,
      headers: { location: "https://elsewhere.test/sign-in-here", "content-security-policy": CSP },
    });
    await expect(run({ page: elsewhere })).rejects.toThrow(/nor a redirect to \/sign-in/);
  });

  it("fails when a form posted from elsewhere is taken", async () => {
    const taken = new Response(null, { status: 303, headers: { "content-security-policy": CSP } });
    await expect(run({ post: taken })).rejects.toThrow(
      /answered 303 to a form posted from elsewhere/,
    );
  });

  it("fails when an answer allows scripts or framing", async () => {
    const open = new Response(null, { status: 302, headers: { location: "/sign-in" } });
    await expect(run({ page: open })).rejects.toThrow(/content security policy ""/);
    const framed = new Response(null, {
      status: 302,
      headers: { location: "/sign-in", "content-security-policy": "default-src 'none'" },
    });
    await expect(
      checkPortalDoor("https://admin.test", withPortal({ page: framed })),
    ).rejects.toThrow(/content security policy/);
  });
});

describe("retry window", () => {
  it("waits at least five minutes for new certificates", () => {
    // The first production deploy saw TLS fail for about two minutes after the custom domain was added.
    expect((ATTEMPTS - 1) * RETRY_DELAY_MS).toBeGreaterThanOrEqual(5 * 60_000);
  });
});

describe("checkInBrowser", () => {
  it("waits until the web app marks the page with the API's commit (decision 600)", async () => {
    // A stand-in web app that, like the welcome screen, sets the mark after its health call.
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(
        "<!doctype html><script>setTimeout(() => { document.documentElement.dataset.apiCommit = 'abc1234' }, 200)</script>",
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await expect(checkInBrowser(`http://127.0.0.1:${port}/`, "abc1234")).resolves.toBeUndefined();
    } finally {
      server.close();
    }
  }, 30_000);
});
