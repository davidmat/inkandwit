import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compare, look, markOf, PERMISSIONS, tokenLink } from "./cloudflare-token.ts";

const ACCOUNT = "/client/v4/accounts/acc";

/** Cloudflare, for a token that may do everything but what `refused` names. */
function cloudflare({ refused = [] as string[], person = false, status = "active" } = {}) {
  const asked: string[] = [];
  const answer = (code: number, result: unknown) =>
    new Response(JSON.stringify({ success: code === 200, result }), { status: code });
  const stand = (async (address: string, init?: RequestInit) => {
    expect(init?.method ?? "GET").toBe("GET");
    const { pathname } = new URL(address);
    asked.push(pathname);
    if (refused.some((path) => pathname.endsWith(path))) return answer(403, null);
    if (pathname === `${ACCOUNT}/tokens/verify`)
      return person ? answer(401, null) : answer(200, { id: "token-1", status });
    if (pathname === "/client/v4/user/tokens/verify")
      return person ? answer(200, { id: "token-2", status }) : answer(401, null);
    if (pathname === `${ACCOUNT}/workers/domains`) return answer(200, [{ zone_id: "zone" }]);
    return answer(200, []);
  }) as typeof fetch;
  return { stand, asked };
}

describe("a look at a token", () => {
  it("only reads, and gives a mark that is not the token's id", async () => {
    const { stand, asked } = cloudflare();
    expect(await look("secret", "acc", stand)).toEqual({ mark: markOf("token-1"), missing: [] });
    expect(markOf("token-1")).not.toContain("token-1");
    expect(asked).toContain("/client/v4/zones/zone/workers/routes");
  });

  it("knows a token that belongs to a person", async () => {
    const { stand } = cloudflare({ person: true });
    expect((await look("secret", "acc", stand)).mark).toBe(markOf("token-2"));
  });

  it("names each permission that is missing", async () => {
    for (const { name, read } of PERMISSIONS) {
      const path = read ? (read.split("?")[0] as string) : "/zones/zone/workers/routes";
      const { stand } = cloudflare({ refused: [path] });
      expect((await look("secret", "acc", stand)).missing).toEqual([name]);
    }
  });

  it("refuses one that is no longer active, and blames no token for an outage", async () => {
    await expect(look("secret", "acc", cloudflare({ status: "expired" }).stand)).rejects.toThrow(
      "no longer active",
    );
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await expect(look("secret", "acc", down)).rejects.toThrow("try again later");
  });
});

describe("the comparison", () => {
  it("is content only with two tokens and none for the repository", () => {
    expect(compare({ repository: "", staging: "a", production: "b" })).toEqual([]);
    expect(compare({ repository: "", staging: "a", production: "a" })).toHaveLength(1);
    expect(compare({ repository: "c", staging: "a", production: "b" })).toHaveLength(1);
    expect(compare({ repository: "", staging: "a", production: "" })).toEqual([
      "production has no token that works",
    ]);
    expect(compare({ repository: "c", staging: "a", production: "c" })).toEqual([
      "production uses the repository's token",
      "the repository still has a token of its own: delete that secret",
    ]);
  });
});

describe("the repository", () => {
  const WORKFLOWS = new URL("../.github/workflows/", import.meta.url);

  it("gives the Cloudflare token only to jobs that name their environment", () => {
    let found = 0;
    for (const file of readdirSync(WORKFLOWS)) {
      const text = readFileSync(new URL(file, WORKFLOWS), "utf8");
      const jobs = text.slice(text.search(/^jobs:$/m)).split(/^(?= {2}[\w-]+:$)/m);
      for (const job of jobs.slice(1)) {
        if (!job.includes("secrets.CLOUDFLARE_API_TOKEN")) continue;
        found++;
        const name = `${file} ${job.slice(0, job.indexOf(":")).trim()}`;
        // The one job that asks whether the repository still has a token of its own.
        if (name === "cloudflare-tokens.yml repository") continue;
        expect(job, name).toMatch(/^ {4}environment:/m);
      }
    }
    expect(found).toBeGreaterThanOrEqual(7);
  });

  it("documents the same links and permissions as the code", () => {
    const page = readFileSync(new URL("../docs/security.md", import.meta.url), "utf8");
    for (const environment of ["staging", "production"])
      expect(page).toContain(`(${tokenLink(environment)})`);
    for (const { name } of PERMISSIONS) expect(page).toContain(name);
  });
});
