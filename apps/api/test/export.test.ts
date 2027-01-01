/**
 * Downloading everything (milestone 20, criterion 6; decision 965): a member's archives hold all
 * that is kept about them, open with an ordinary unpacker, and hold no secret, no amount and
 * nothing of another member.
 */
import { env } from "cloudflare:test";
import type { ExportPlan } from "@library/schema";
import { beforeAll, describe, expect, it } from "vitest";
import { MEMBER_TABLES } from "../src/account-removal";
import { forgetSessions } from "../src/auth";
import { EXPORT, exportPart, exportPlan, readme } from "../src/export";
import { newId } from "../src/util";
import { zip } from "../src/zip";
import { call, createUser, testEnv } from "./helpers";
import { CANARY, everythingOf, type Library, seed } from "./isolation-seed";
import { moveToStore } from "./store-copy";
import { unzip } from "./unzip";

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

async function download(cookie: string): Promise<Map<string, string>> {
  const plan = (await (await call("/membership/export", { cookie })).json()) as ExportPlan;
  const files = new Map<string, string>();
  for (const part of plan.parts) {
    const response = await call(`/membership/export/archive?part=${encodeURIComponent(part.id)}`, {
      cookie,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    expect(response.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="ink-and-wit-[a-z0-9-]+\.zip"$/,
    );
    for (const [name, body] of await unzip(await response.arrayBuffer())) {
      expect(files.has(name), name).toBe(false);
      files.set(name, text(body));
    }
  }
  return files;
}

let alice: { id: string; cookie: string };
let bob: { id: string; cookie: string };
let library: Library;
beforeAll(async () => {
  alice = await createUser("Alice");
  bob = await createUser("Bob");
  library = await seed(alice);
  await env.SNAPSHOTS.put(`media/${alice.id}/${library.item}/original`, new Uint8Array(200_000), {
    httpMetadata: { contentType: "audio/mpeg" },
  });
});

describe("a member's archives", () => {
  it("have a rule for every table with a member's rows", () => {
    expect(Object.keys(EXPORT).sort()).toEqual([...MEMBER_TABLES].sort());
  });

  it("hold the library to read, every table as JSON, and the files", async () => {
    const files = await download(alice.cookie);
    const names = [...files.keys()];
    const item = names.find((name) => /^items\/.*\.md$/.test(name)) as string;
    expect(files.get(item)).toContain(`url: "https://example.com/${CANARY}"`);
    expect(files.get(item)).toContain(`> ${CANARY} quote`);
    expect(files.get(item)).toContain(`Note: ${CANARY} note`);
    expect(files.get(item)).toContain(`Paragraph 3 of a private article about ${CANARY}`);
    expect(names.some((name) => /^Encyclopedia\/.*\.md$/.test(name))).toBe(true);
    expect(names.some((name) => /^Writing\/.*\.md$/.test(name))).toBe(true);
    expect(files.get(`files/media/${library.item}/original.mp3`)?.length).toBe(200_000);
    expect(names.some((name) => /^files\/snapshots\/.*\.html$/.test(name))).toBe(true);
    expect(JSON.parse(files.get("data/account.json") as string)).toMatchObject({ id: alice.id });

    // Every row of every exported table is there, whoever made the list.
    for (const [table, rule] of Object.entries(EXPORT)) {
      if (!("in" in rule) || rule.in !== "data") {
        expect(files.has(`data/${table}.json`), table).toBe(false);
        continue;
      }
      const rows = JSON.parse(files.get(`data/${table}.json`) as string) as unknown[];
      const kept = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
        .bind(alice.id)
        .first<{ n: number }>();
      expect(rows.length, table).toBe(kept?.n);
    }
  });

  it("hold no secret, no amount, and say what is left out", async () => {
    const files = await download(alice.cookie);
    const found = new Set<string>();
    const walk = (value: unknown, file: string) => {
      if (Array.isArray(value)) for (const one of value) walk(one, file);
      else if (value && typeof value === "object")
        for (const [name, one] of Object.entries(value)) {
          if (/token|secret|p256dh|auth$|endpoint|public_key|cost|budget|micro_eur/.test(name))
            found.add(`${file}: ${name}`);
          walk(one, file);
        }
    };
    for (const [name, body] of files)
      if (/^(data|items)\/.*\.json$/.test(name)) walk(JSON.parse(body), name);
    expect([...found]).toEqual([]);
    for (const [table, rule] of Object.entries(EXPORT))
      expect(readme(0), table).toContain(
        "in" in rule && rule.in === "data" ? `\`${table}.json\`` : "out" in rule ? rule.out : "",
      );
    expect(readme(0)).not.toContain("undefined");
  });

  it("hold each file once when files come and go between the list and the downloads", async () => {
    const carol = await createUser("Carol");
    const key = (name: string) => `captures/${carol.id}/item/${name}`;
    const names = Array.from({ length: 502 }, (_, i) => String(i).padStart(4, "0"));
    for (const name of names) await env.SNAPSHOTS.put(key(name), name);
    const files = (await exportPlan(testEnv, carol.id)).parts.filter((p) => p.kind === "files");
    expect(files.map((part) => part.count)).toEqual([500, 2]);
    // One more in the first archive's range, one less, and the last of that archive itself.
    await env.SNAPSHOTS.put(key("0001-new"), "new");
    await env.SNAPSHOTS.delete([key("0007"), key("0008"), key("0499")]);
    const got: string[] = [];
    for (const part of files) {
      const archive = exportPart(testEnv, carol.id, part.id);
      const unpacked = await unzip(await new Response(archive?.body).arrayBuffer());
      got.push(...[...unpacked.values()].map(text));
    }
    const left = names.filter((name) => !["0007", "0008", "0499"].includes(name));
    expect(got.sort()).toEqual([...left, "new"].sort());
  });

  it("hold an item whose text cannot be read, with that text as it is", async () => {
    const eve = await createUser("Eve");
    const its = await seed(eve);
    await env.DB.prepare("UPDATE contents SET blocks = '[broken' WHERE item_id = ?")
      .bind(its.item)
      .run();
    const files = await download(eve.cookie);
    const name = [...files.keys()].find((n) => n.includes(its.item) && n.endsWith(".md"));
    expect(files.get(name as string)).not.toContain("## Text");
    expect(files.get((name as string).replace(/md$/, "json"))).toContain('"blocks":"[broken"');
  });

  it("keep the links and the pictures of an item's text", async () => {
    const eve = await createUser("Eve");
    const its = await seed(eve);
    const blocks = [
      {
        type: "paragraph",
        content: [{ text: "See " }, { text: "the paper", href: "https://arxiv.org/pdf/1" }],
      },
      { type: "image", src: "https://example.com/plot.png", alt: "A plot" },
    ];
    await env.DB.prepare("UPDATE contents SET blocks = ? WHERE item_id = ?")
      .bind(JSON.stringify(blocks), its.item)
      .run();
    const files = await download(eve.cookie);
    const name = [...files.keys()].find((n) => n.includes(its.item) && n.endsWith(".md"));
    expect(files.get(name as string)).toContain("See [the paper](https://arxiv.org/pdf/1)");
    expect(files.get(name as string)).toContain("![A plot](https://example.com/plot.png)");
  });

  it("give a long title in any alphabet a name that every system takes", async () => {
    const eve = await createUser("Eve");
    const its = await seed(eve);
    await env.DB.prepare("UPDATE items SET title = ? WHERE id = ?")
      .bind("図書館".repeat(60), its.item)
      .run();
    const name = [...(await download(eve.cookie)).keys()].find((n) =>
      n.endsWith(`(${its.item}).json`),
    );
    expect(name).toMatch(/^items\/図書館/);
    expect(new TextEncoder().encode(name?.slice("items/".length)).length).toBeLessThanOrEqual(255);
  });

  it("send the browser back to the page with the reason when one is not downloaded", async () => {
    const dan = await createUser("Dan");
    const ask = (query: string) =>
      call(`/membership/export/archive${query}`, { cookie: dan.cookie, redirect: "manual" });
    const to = (response: Response) => new URL(response.headers.get("Location") as string);
    const outside = btoa(JSON.stringify({ k: "files", n: 1, folder: -1 }));
    for (const query of ["", "?part=nonsense", `?part=${outside}`]) {
      const refused = await ask(query);
      expect(refused.status).toBe(303);
      expect(to(refused).origin).toBe(env.WEB_ORIGIN);
      expect(to(refused).searchParams.get("download")).toBe("gone");
    }
    // The limit counts by the minute, which may turn while this asks.
    const answers: Response[] = [];
    for (let i = 0; i < 62; i++) answers.push(await ask("?part=nonsense"));
    expect(answers.every((answer) => answer.status === 303)).toBe(true);
    expect(answers.some((answer) => to(answer).searchParams.get("download") === "busy")).toBe(true);
  });

  it("hold nothing of another member, also when asked for with that member's parts", async () => {
    const hers = (await (
      await call("/membership/export", { cookie: alice.cookie })
    ).json()) as ExportPlan;
    const before = await everythingOf(alice.id);
    for (const part of hers.parts) {
      const response = await call(
        `/membership/export/archive?part=${encodeURIComponent(part.id)}`,
        { cookie: bob.cookie },
      );
      const files = await unzip(await response.arrayBuffer());
      for (const [name, body] of files) {
        expect(name).not.toContain(CANARY);
        expect(text(body), name).not.toContain(CANARY);
        expect(text(body), name).not.toContain(alice.id);
      }
    }
    expect(await everythingOf(alice.id)).toEqual(before);
    expect([...(await download(bob.cookie)).values()].join("\n")).not.toContain(CANARY);
  });

  it("are for a member who is signed in", async () => {
    expect((await call("/membership/export")).status).toBe(401);
    expect((await call("/membership/export/archive?part=nothing")).status).toBe(401);
  });

  it("split a large library, with each item and each file in one of them", async () => {
    const carol = await createUser("Carol");
    const ids = Array.from({ length: 1003 }, () => newId());
    // Ids that begin alike, in one archive or in two, still give each item a file of its own.
    for (let i = 1; i < ids.length; i += 2)
      ids[i] = `${ids[i - 1]?.slice(0, 8)}${ids[i]?.slice(8)}`;
    for (let i = 0; i < ids.length; i += 50)
      await env.DB.batch(
        ids
          .slice(i, i + 50)
          .map((id) =>
            env.DB.prepare(
              "INSERT INTO items (id, user_id, url, title, status, created_at, updated_at) VALUES (?, ?, ?, 'Same: title/', 'ready', 1, 1)",
            ).bind(id, carol.id, `https://example.com/${id}`),
          ),
      );
    // In the last folder but one and the last, so the parts cross from one to the next.
    await Promise.all(
      Array.from({ length: 520 }, (_, i) =>
        env.SNAPSHOTS.put(`${i % 2 ? "captures" : "media"}/${carol.id}/i/${i}`, `file ${i}`),
      ),
    );
    const plan = await exportPlan(testEnv, carol.id);
    expect(plan.parts.map((part) => [part.kind, part.count])).toEqual([
      ["data", 0],
      ["items", 500],
      ["items", 500],
      ["items", 3],
      ["files", 500],
      ["files", 20],
    ]);
    const names: string[] = [];
    for (const part of plan.parts.slice(1)) {
      const archive = exportPart(testEnv, carol.id, part.id);
      const files = await unzip(await new Response(archive?.body).arrayBuffer());
      names.push(...files.keys());
    }
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => name.endsWith(".md"))).toHaveLength(1003);
    expect(names.filter((name) => name.startsWith("files/"))).toHaveLength(520);
    expect(names.find((name) => name.endsWith(".md"))).toMatch(
      /^items\/Same title \([0-9a-f-]{36}\)\.md$/,
    );
  }, 60_000);
});

describe("the archive's format", () => {
  it("keeps every byte, compressed or not, in names of any alphabet", async () => {
    const noise = new Uint8Array(300_000);
    for (let i = 0; i < noise.length; i += 65_536)
      crypto.getRandomValues(noise.subarray(i, i + 65_536));
    const files = await unzip(
      await new Response(
        zip(
          (async function* () {
            yield {
              name: "été/日本.txt",
              at: 0,
              body: [new TextEncoder().encode("a".repeat(9_000))],
            };
            yield { name: "noise.bin", at: Date.now(), body: [noise], packed: true };
            yield { name: "empty", at: Date.now(), body: [], packed: true };
          })(),
        ),
      ).arrayBuffer(),
    );
    expect(text(files.get("été/日本.txt"))).toBe("a".repeat(9_000));
    expect(files.get("noise.bin")).toEqual(noise);
    expect(files.get("empty")?.length).toBe(0);
  });

  it("stops reading when the download is given up", async () => {
    for (const packed of [true, false]) {
      let closed = false;
      const endless = zip(
        (async function* () {
          yield {
            name: "x",
            at: 0,
            packed,
            body: (async function* () {
              try {
                for (;;) yield crypto.getRandomValues(new Uint8Array(60_000));
              } finally {
                closed = true;
              }
            })(),
          };
        })(),
      ).getReader();
      for (let i = 0; i < 5; i++) await endless.read();
      await endless.cancel();
      expect(closed, packed ? "packed" : "compressed").toBe(true);
    }
  });

  it("fails the download when an entry cannot be read, rather than ending it early", async () => {
    const broken = zip(
      (async function* () {
        yield {
          name: "x",
          at: 0,
          body: (async function* () {
            yield new Uint8Array(10);
            throw new Error("gone");
          })(),
        };
      })(),
    );
    await expect(new Response(broken).arrayBuffer()).rejects.toThrow("gone");
  });
});

/** The archive of a library in its member's store (decision 1154, #558). */
describe("the archives of a library in a store of its own", () => {
  it("hold what they held while the library was in the database, each table read where it lives", async () => {
    const erin = await createUser("Erin");
    await seed(erin);
    const before = await download(erin.cookie);
    expect(await moveToStore(erin.id)).toBeGreaterThan(0);
    forgetSessions();
    const after = await download(erin.cookie);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    // A table's rows come in the order they were written, which the copy into a store need not
    // keep: a list is held to the same rows, a file to read to the same words.
    const rows = (body: string | undefined) => {
      try {
        const list = JSON.parse(body ?? "") as unknown;
        return Array.isArray(list) ? list.map((row) => JSON.stringify(row)).sort() : body;
      } catch {
        return body;
      }
    };
    for (const [name, body] of before)
      expect(name.endsWith(".json") ? rows(after.get(name)) : after.get(name), name).toEqual(
        name.endsWith(".json") ? rows(body) : body,
      );
    // The library's tables and the account's are both there, and the member's words with them.
    expect(after.get("data/usage.json")).toBeDefined();
    expect(after.get("data/highlights.json")).toContain(CANARY);
    expect(after.get("data/account.json")).toContain("Erin");
  });
});
