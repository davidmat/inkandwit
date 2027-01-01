import { createVerify, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  API,
  assertion,
  builtAt,
  compareVersions,
  connect,
  fingerprint,
  type ItemStatus,
  main,
  release,
  SCOPE,
  type Store,
  standing,
  TOKEN_URL,
} from "./chrome-web-store.ts";

async function built(manifest: Record<string, unknown>, code: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "store-"));
  await mkdir(join(dir, "icons"));
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(dir, "background.js"), code);
  await writeFile(join(dir, "icons", "16.png"), "png");
  return dir;
}

describe("fingerprint", () => {
  it("ignores the version, which changes with every build, and sees any change to the code", async () => {
    const one = await built({ name: "Library", version: "0.4.0.180" }, "save()");
    const two = await built(
      { name: "Library", version: "0.4.0.181", version_name: "0.4.0.181 (abc1234)" },
      "save()",
    );
    const three = await built({ name: "Library", version: "0.4.0.182" }, "save(); highlight()");
    const four = await built(
      { name: "Library", version: "0.4.0.182", permissions: ["tabs"] },
      "save()",
    );
    expect(await fingerprint(one)).toBe(await fingerprint(two));
    expect(await fingerprint(three)).not.toBe(await fingerprint(one));
    expect(await fingerprint(four)).not.toBe(await fingerprint(one));
  });
});

describe("compareVersions", () => {
  it("compares part by part, as Chrome does", () => {
    expect(compareVersions("0.4.0.10", "0.4.0.9")).toBe(1);
    expect(compareVersions("0.4.0", "0.4.0.0")).toBe(0);
    expect(compareVersions("0.4.0.200", "0.5.0.1")).toBe(-1);
  });
});

describe("signing in", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = {
    client_email: "publisher@library.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };

  it("signs a JWT for the store's scope with the service account's key", () => {
    const jwt = assertion(account, Date.UTC(2026, 11, 10));
    const [header, claims, signature] = jwt.split(".") as [string, string, string];
    const verify = createVerify("RSA-SHA256");
    verify.update(`${header}.${claims}`);
    expect(verify.verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    const body = JSON.parse(Buffer.from(claims, "base64url").toString());
    expect(body).toMatchObject({ iss: account.client_email, scope: SCOPE, aud: TOKEN_URL });
    expect(body.exp - body.iat).toBe(3600);
  });

  it("calls the v2 API for the item with the access token", async () => {
    const calls: { url: string; method: string; auth: string | undefined }[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method: init?.method ?? "GET", auth: headers.Authorization });
      if (url === TOKEN_URL) return Response.json({ access_token: "token-1" });
      if (url.endsWith(":upload")) return Response.json({ uploadState: "SUCCEEDED" });
      if (url.endsWith(":publish")) return Response.json({ state: "PENDING_REVIEW" });
      return Response.json({});
    }) as typeof fetch;
    const store = await connect({ account, publisher: "pub-1", item: "item-1" }, fake);
    await store.status();
    await store.upload(new Uint8Array([1, 2]));
    expect((await store.publish()).state).toBe("PENDING_REVIEW");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${TOKEN_URL}`,
      `GET ${API}/v2/publishers/pub-1/items/item-1:fetchStatus`,
      `POST ${API}/upload/v2/publishers/pub-1/items/item-1:upload`,
      `POST ${API}/v2/publishers/pub-1/items/item-1:publish`,
    ]);
    expect(calls.slice(1).every((call) => call.auth === "Bearer token-1")).toBe(true);
  });

  it("names what the store refused", async () => {
    const fake = (async (input: string | URL | Request) =>
      String(input) === TOKEN_URL
        ? Response.json({ access_token: "t" })
        : new Response('{"error":"forbidden"}', { status: 403 })) as typeof fetch;
    const store = await connect({ account, publisher: "p", item: "i" }, fake);
    await expect(store.status()).rejects.toThrow(/report the item's status: 403/);
  });
});

function stand_in(status: ItemStatus, uploads: { uploadState?: string }[] = []) {
  const done: string[] = [];
  const statuses = [status];
  const store: Store & { done: string[]; statuses: ItemStatus[] } = {
    done,
    statuses,
    async status() {
      done.push("status");
      return statuses.length > 1 ? (statuses.shift() as ItemStatus) : (statuses[0] as ItemStatus);
    },
    async upload() {
      done.push("upload");
      return uploads.shift() ?? { uploadState: "SUCCEEDED" };
    },
    async publish() {
      done.push("publish");
      return { state: "PENDING_REVIEW" };
    },
  };
  return store;
}

const published = (version: string) => ({
  state: "PUBLISHED",
  distributionChannels: [{ crxVersion: version, deployPercentage: 100 }],
});
const zip = new Uint8Array([80, 75]);
const quiet = { log: () => {}, sleep: async () => {} };

describe("release", () => {
  it("uploads a newer version and submits it", async () => {
    const store = stand_in({ publishedItemRevisionStatus: published("0.4.0.170") });
    const outcome = await release(store, zip, "0.4.0.181", quiet);
    expect(outcome).toEqual({ published: true, state: "PENDING_REVIEW" });
    expect(store.done).toEqual(["status", "upload", "publish"]);
  });

  it("waits for an upload the store is still processing", async () => {
    const store = stand_in({ publishedItemRevisionStatus: published("0.4.0.170") }, [
      { uploadState: "IN_PROGRESS" },
    ]);
    store.statuses.push(
      { lastAsyncUploadState: "IN_PROGRESS" },
      { lastAsyncUploadState: "SUCCEEDED" },
    );
    const outcome = await release(store, zip, "0.4.0.181", quiet);
    expect(outcome.published).toBe(true);
    expect(store.done).toEqual(["status", "upload", "status", "status", "publish"]);
  });

  it("does not submit a failed upload", async () => {
    const store = stand_in({}, [{ uploadState: "FAILED" }]);
    await expect(release(store, zip, "0.4.0.181", quiet)).rejects.toThrow(/FAILED/);
    expect(store.done).not.toContain("publish");
  });

  it("leaves a version in review alone", async () => {
    const store = stand_in({
      publishedItemRevisionStatus: published("0.4.0.170"),
      submittedItemRevisionStatus: {
        state: "PENDING_REVIEW",
        distributionChannels: [{ crxVersion: "0.4.0.175" }],
      },
    });
    const outcome = await release(store, zip, "0.4.0.181", quiet);
    expect(outcome).toEqual({
      published: false,
      reason: "version 0.4.0.175 is still in review; the next production deploy tries again",
    });
    expect(store.done).toEqual(["status"]);
  });

  it("does not upload a version the store already has", async () => {
    const store = stand_in({ publishedItemRevisionStatus: published("0.4.0.181") });
    expect(await release(store, zip, "0.4.0.181", quiet)).toEqual({
      published: false,
      reason: "the store already has version 0.4.0.181",
    });
    expect(store.done).toEqual(["status"]);
  });

  it("submits again after a rejection", async () => {
    const store = stand_in({
      publishedItemRevisionStatus: published("0.4.0.170"),
      submittedItemRevisionStatus: {
        state: "REJECTED",
        distributionChannels: [{ crxVersion: "0.4.0.175" }],
      },
    });
    expect((await release(store, zip, "0.4.0.181", quiet)).published).toBe(true);
  });

  it("stops when the item was taken down", async () => {
    const store = stand_in({ takenDown: true });
    await expect(release(store, zip, "0.4.0.181", quiet)).rejects.toThrow(/taken down/);
  });
});

describe("what the store serves beside what main builds", () => {
  const now = Date.UTC(2027, 0, 1);
  const built = (days: number) => () => now - days * 24 * 60 * 60_000;
  const status = { publishedItemRevisionStatus: published("0.4.0.157") };

  it("names both versions, and warns once the store is days behind", () => {
    const late = standing(status, "0.4.0.380", { now, builtAt: built(18) });
    expect(late.line).toBe("The store serves version 0.4.0.157; main builds version 0.4.0.380.");
    expect(late.warning).toContain("version 0.4.0.157, built 18 days ago");
    expect(standing(status, "0.4.0.380", { now, builtAt: built(2) }).warning).toBeNull();
    // A version this history does not count is still older than main's.
    expect(standing(status, "0.4.0.380", { now, builtAt: () => null }).warning).toContain(
      "built on a day this history does not tell",
    );
    // Level with main, though the cache has forgotten that this build was submitted.
    expect(standing(status, "0.4.0.157", { now, builtAt: built(18) }).warning).toBeNull();
  });

  it("does not warn when the extension has not changed since the store's version", () => {
    const same = { now, builtAt: built(40), submittedBefore: true };
    expect(standing(status, "0.4.0.380", same).warning).toBeNull();
    // Submitted and turned down: the store does stand still.
    const rejected = {
      ...status,
      submittedItemRevisionStatus: {
        state: "REJECTED",
        distributionChannels: [{ crxVersion: "0.4.0.380" }],
      },
    };
    const answer = standing(rejected, "0.4.0.381", same);
    expect(answer.line).toContain("Version 0.4.0.380 is REJECTED.");
    expect(answer.warning).toContain("40 days ago");
  });

  it("reads a version's day from the commit its fourth part counts", () => {
    expect(builtAt("0.4.0.2", () => ["100", "200", "300"])).toBe(200_000);
    expect(builtAt("0.4.0.9", () => ["100"])).toBeNull();
    expect(builtAt("0.4.0", () => ["100"])).toBeNull();
  });
});

describe("the publish command", () => {
  async function files() {
    const dir = await mkdtemp(join(tmpdir(), "store-run-"));
    const zipPath = join(dir, "package.zip");
    await writeFile(zipPath, "PK");
    const summary = join(dir, "summary.md");
    const output = join(dir, "output");
    await writeFile(summary, "");
    await writeFile(output, "");
    return { zipPath, summary, output };
  }
  const read = (path: string) => readFile(path, "utf8");
  const configured = {
    CHROME_WEB_STORE_SERVICE_ACCOUNT: JSON.stringify({ client_email: "a@b", private_key: "k" }),
    CHROME_WEB_STORE_PUBLISHER_ID: "pub-1",
    CHROME_WEB_STORE_ITEM_ID: "item-1",
    EXTENSION_VERSION: "0.4.0.181",
  };

  it("uploads nothing and does not fail when the store is not set up", async () => {
    const { zipPath, summary, output } = await files();
    let connected = false;
    await main(
      ["publish", zipPath],
      { GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output, CHROME_WEB_STORE_ITEM_ID: "item-1" },
      async () => {
        connected = true;
        return stand_in({});
      },
    );
    expect(connected).toBe(false);
    expect(await read(summary)).toContain("not set up yet");
    expect(await read(output)).toBe("");
  });

  it("fails with the key and without an ID, naming the variable", async () => {
    const { zipPath, summary, output } = await files();
    for (const missing of ["CHROME_WEB_STORE_PUBLISHER_ID", "CHROME_WEB_STORE_ITEM_ID"] as const) {
      await expect(
        main(
          ["publish", zipPath],
          {
            ...configured,
            // An unset repository variable reaches the step as an empty string.
            [missing]: "",
            GITHUB_STEP_SUMMARY: summary,
            GITHUB_OUTPUT: output,
          },
          async () => stand_in({}),
          quiet,
        ),
      ).rejects.toThrow(missing);
      expect(await read(summary)).toContain(`the variable ${missing}`);
    }
    expect(await read(output)).toBe("");
  });

  it("uploads nothing for a build submitted before, and still names the versions", async () => {
    const { zipPath, summary, output } = await files();
    const store = stand_in({ publishedItemRevisionStatus: published("0.4.0.170") });
    await main(
      ["publish", zipPath],
      {
        ...configured,
        ALREADY_SUBMITTED: "true",
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_OUTPUT: output,
      },
      async () => store,
      quiet,
    );
    expect(store.done).toEqual(["status"]);
    expect(await read(output)).toBe("");
    expect(await read(summary)).toContain(
      "The store serves version 0.4.0.170; main builds version 0.4.0.181.",
    );
    expect(await read(summary)).toContain("this build was submitted before");
  });

  it("reports a submitted version to the workflow", async () => {
    const { zipPath, summary, output } = await files();
    const store = stand_in({ publishedItemRevisionStatus: published("0.4.0.170") });
    await main(
      ["publish", zipPath],
      { ...configured, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output },
      async (config) => {
        expect(config).toMatchObject({ publisher: "pub-1", item: "item-1" });
        return store;
      },
      quiet,
    );
    expect(store.done).toEqual(["status", "upload", "publish"]);
    expect(await read(output)).toBe("published=true\n");
    expect(await read(summary)).toContain("version 0.4.0.181 submitted");
  });

  it("does not report a skipped upload as submitted", async () => {
    const { zipPath, summary, output } = await files();
    await main(
      ["publish", zipPath],
      { ...configured, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output },
      async () => stand_in({ publishedItemRevisionStatus: published("0.4.0.181") }),
      quiet,
    );
    expect(await read(output)).toBe("");
    expect(await read(summary)).toContain("the store already has version 0.4.0.181");
  });
});
