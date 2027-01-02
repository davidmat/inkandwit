/**
 * Fair use: a limit on what a member stores (issue #427, decisions 767 and 870). The schedule
 * measures what each account keeps in files, the admin sets how much one may keep, and at that a
 * new file finds no room at any of the four doors a large file comes through, each answering with
 * the same line. A link still saves, and deleting an item for good makes room at once.
 *
 * The test files share one database and one bucket, so a test here makes its own accounts, marks
 * everybody else's files as measured before it runs the step, and fills an account by writing
 * what was measured for it: the limit itself is everyone's and is changed only for a moment.
 */
import { env } from "cloudflare:test";
import { Item, ItemHighlights, ItemList, ItemMedia, SaveResponse } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { runRemovals } from "../src/account-removal";
import { actorOf } from "../src/admin-audit";
import { fairUseFigures, setFairUse, storageLimitBytes } from "../src/fair-use";
import { runJob } from "../src/jobs";
import type { StageDeps } from "../src/pipeline";
import { rollUp, statistics } from "../src/statistics";
import {
  addStored,
  holdRoom,
  LISTS_PER_RUN,
  MEASURE_EVERY_MS,
  measureStorage,
  NO_ROOM,
} from "../src/storage";
import { newId } from "../src/util";
import {
  call,
  createUser,
  drainQueue,
  noFetch,
  resetModels,
  testEnv,
  withPortalSetting,
} from "./helpers";
import { clearQueue, saveAndProcess } from "./intelligence";

beforeEach(() => {
  resetModels();
  clearQueue();
});

const DAY = MEASURE_EVERY_MS;
const GB = 1_000_000_000;

type Row = {
  measured_bytes: number;
  measured_at: number | null;
  delta_bytes: number;
  scan_started_at: number | null;
  scan_prefix: number;
  scan_after: string | null;
  scan_bytes: number;
  scan_files: number;
};

const row = (userId: string) =>
  env.DB.prepare("SELECT * FROM member_storage WHERE user_id = ?").bind(userId).first<Row>();

/** What the account is counted as keeping: the last measurement and what came and went since. */
async function kept(userId: string): Promise<number> {
  const found = await row(userId);
  return (found?.measured_bytes ?? 0) + (found?.delta_bytes ?? 0);
}

/** A file of this many bytes in the bucket. */
const put = (key: string, bytes: number) => env.SNAPSHOTS.put(key, new Uint8Array(bytes));

const filesUnder = async (prefix: string) =>
  (await env.SNAPSHOTS.list({ prefix })).objects.map((object) => object.key);

/**
 * Marks every account but these as measured at `at`, with no measurement under way, so a run of
 * the step before then looks at these alone: the other files' accounts are many more than one run
 * takes.
 */
async function othersMeasured(at: number, ...mine: string[]): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO member_storage (user_id, measured_at, updated_at)
     SELECT id, ?1, ?1 FROM users WHERE id NOT IN (${mine.map(() => "?").join(", ")})
     ON CONFLICT(user_id) DO UPDATE
       SET measured_at = excluded.measured_at, scan_started_at = NULL, scan_prefix = 0,
           scan_after = NULL, scan_bytes = 0, scan_files = 0, scan_delta = 0`,
  )
    .bind(at, ...mine)
    .run();
}

/** Sets what was measured for an account, as the step would have found it. */
async function measuredAs(userId: string, bytes: number, at = Date.now()): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO member_storage (user_id, measured_bytes, measured_at, updated_at)
     VALUES (?1, ?2, ?3, ?3)
     ON CONFLICT(user_id) DO UPDATE
       SET measured_bytes = excluded.measured_bytes, measured_at = excluded.measured_at,
           delta_bytes = 0`,
  )
    .bind(userId, bytes, at)
    .run();
}

/** An account that keeps as much as anyone may. */
const fill = async (userId: string) => measuredAs(userId, await storageLimitBytes(env.DB));

/** The bucket, answering a listing with this many files at most, as R2 does with a thousand. */
const listing = (files: number): Env =>
  ({
    ...testEnv,
    SNAPSHOTS: {
      list: (options: R2ListOptions) => env.SNAPSHOTS.list({ ...options, limit: files }),
    },
  }) as unknown as Env;

async function save(cookie: string, url: string, html?: string) {
  const response = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url, ...(html ? { html } : {}) }),
  });
  expect(response.status).toBe(202);
  return SaveResponse.parse(await response.json()).id;
}

const upload = (cookie: string, name: string, bytes: Uint8Array) =>
  call(`/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    cookie,
    body: bytes,
    headers: { "Content-Type": "application/pdf", "Content-Length": String(bytes.byteLength) },
  });

const item = async (cookie: string, id: string) =>
  Item.parse(await (await call(`/items/${id}`, { cookie })).json());

/** The files the pipeline may fetch, each answered as its server would. */
function files(map: Record<string, () => Response>): StageDeps {
  return {
    ...noFetch,
    fetchFile: async (url) => {
      const found = map[url];
      if (!found) throw new Error(`unexpected fetch of ${url}`);
      return found();
    },
  };
}

const PAGE = `<!doctype html><html lang="en"><head><title>Shelves</title></head><body>
<article><h1>Shelves</h1>
${Array.from({ length: 6 }, (_, i) => `<p>Paragraph ${i} of a page about shelves and how much each of them holds before it is full.</p>`).join("\n")}
</article></body></html>`;

describe("measuring what an account keeps in files", () => {
  it("adds up an account's files under every prefix, a day apart, and nobody else's", async () => {
    const at = Date.now();
    const ann = await createUser("Ann");
    const bob = await createUser("Bob");
    await othersMeasured(at + 10 * DAY, ann.id, bob.id);
    await put(`snapshots/${ann.id}/i1/original`, 1000);
    await put(`renditions/${ann.id}/i1/assets/a.png`, 200);
    await put(`media/${ann.id}/i2/original`, 30_000);
    await put(`captures/${ann.id}/i1/h1`, 40);
    await put(`incoming/${ann.id}/i3.html`, 5);
    await put(`media/${bob.id}/i9/original`, 7);

    // With no listings left to make, everybody waits for the next run.
    expect(await measureStorage(testEnv, at, false, 0)).toEqual({
      measured: 0,
      unfinished: 0,
      orphans: 0,
      waiting: 2,
      files: 0,
    });
    expect(await row(ann.id)).toBeNull();

    expect(await measureStorage(testEnv, at)).toEqual({
      measured: 2,
      unfinished: 0,
      orphans: 0,
      waiting: 0,
      files: 6,
    });
    expect(await row(ann.id)).toMatchObject({
      measured_bytes: 31_245,
      measured_at: at,
      delta_bytes: 0,
      scan_started_at: null,
    });
    expect(await kept(bob.id)).toBe(7);

    // Not again within the day, whatever came since.
    await put(`snapshots/${ann.id}/i4/original`, 100);
    expect(await measureStorage(testEnv, at + DAY - 1)).toMatchObject({ measured: 0, files: 0 });
    expect(await kept(ann.id)).toBe(31_245);
    // A day on, both are measured again.
    expect(await measureStorage(testEnv, at + DAY)).toMatchObject({ measured: 2, files: 7 });
    expect(await row(ann.id)).toMatchObject({ measured_bytes: 31_345, measured_at: at + DAY });

    // The admin's "Run now" measures whatever the day, as the schedule's step does by itself.
    await env.SNAPSHOTS.delete(`media/${ann.id}/i2/original`);
    expect(await measureStorage(testEnv, at + DAY + 1, true)).toMatchObject({ measured: 2 });
    expect(await kept(ann.id)).toBe(1345);
    await put(`captures/${ann.id}/i1/h2`, 55);
    await othersMeasured(Date.now() + 10 * DAY, ann.id);
    await measuredAs(ann.id, 1345, Date.now() - DAY);
    expect(await runJob(testEnv, "storage", false)).toEqual({
      measured: 1,
      unfinished: 0,
      orphans: 0,
      waiting: 0,
      files: 6,
    });
    expect(await kept(ann.id)).toBe(1400);
  });

  it("takes an account of many files over several runs, and two runs never end one measurement twice", async () => {
    const at = Date.now();
    const cat = await createUser("Cat");
    await othersMeasured(at + 10 * DAY, cat.id);
    for (let i = 0; i < 7; i++) await put(`snapshots/${cat.id}/item-${i}/original`, 10);
    for (let i = 0; i < 3; i++) await put(`media/${cat.id}/item-${i}/original`, 10);
    // An upload held room for 300 bytes before the files were ever measured.
    await addStored(env.DB, cat.id, 300);

    // Listings of two files, and two listings a run: four files in, the place is kept.
    const two = listing(2);
    expect(await measureStorage(two, at, false, 2)).toEqual({
      measured: 0,
      unfinished: 1,
      orphans: 0,
      waiting: 0,
      files: 4,
    });
    expect(await row(cat.id)).toMatchObject({
      measured_at: null,
      scan_started_at: at,
      scan_prefix: 0,
      scan_after: `snapshots/${cat.id}/item-3/original`,
      scan_bytes: 40,
      scan_files: 4,
      delta_bytes: 300,
    });
    // A file that comes while the files are being listed stays counted when the listing ends.
    await addStored(env.DB, cat.id, 500);

    // Two runs take the measurement up at the same place: one of them ends it.
    const both = await Promise.all([
      measureStorage(two, at + 1, false, LISTS_PER_RUN),
      measureStorage(two, at + 1, false, LISTS_PER_RUN),
    ]);
    expect(both.map((counts) => counts.measured).sort()).toEqual([0, 1]);
    expect(await row(cat.id)).toMatchObject({
      // Ten files of ten bytes, counted once.
      measured_bytes: 100,
      measured_at: at + 1,
      // What had come before the measurement began is in it now; what came during it is kept.
      delta_bytes: 500,
      scan_started_at: null,
      scan_after: null,
      scan_bytes: 0,
      scan_files: 0,
    });

    // Two runs that both find an account never measured: one of them measures it.
    const dee = await createUser("Dee");
    await put(`incoming/${dee.id}/i1.html`, 9);
    await othersMeasured(at + 10 * DAY, dee.id);
    const first = await Promise.all([measureStorage(testEnv, at), measureStorage(testEnv, at)]);
    expect(first.map((counts) => counts.measured).sort()).toEqual([0, 1]);
    expect(await kept(dee.id)).toBe(9);
  });

  it("deletes a file whose item is gone, and does not count it", async () => {
    const at = Date.now() + 30 * DAY;
    const { id, cookie } = await createUser("Leftovers");
    const item = await saveAndProcess(cookie, "https://shelves.example/still-here", PAGE);
    // As a transcript's stage leaves it, when its item was deleted for good meanwhile.
    await put(`media/${id}/no-such-item/original`, 5000);
    await put(`media/${id}/${item}/original`, 70);
    await othersMeasured(at, id);
    expect(await measureStorage(testEnv, at)).toMatchObject({ measured: 1, orphans: 1 });
    expect(await filesUnder(`media/${id}/`)).toEqual([`media/${id}/${item}/original`]);
    const snapshots = (await env.SNAPSHOTS.list({ prefix: `snapshots/${id}/` })).objects;
    const renditions = (await env.SNAPSHOTS.list({ prefix: `renditions/${id}/` })).objects;
    const rest = [...snapshots, ...renditions].reduce((sum, { size }) => sum + size, 0);
    expect((await row(id))?.measured_bytes).toBe(rest + 70);
  });

  it("measures an account that waits its days before it is deleted, and leaves one whose deletion has begun", async () => {
    const at = Date.now();
    const waits = await createUser("Waits");
    const going = await createUser("Going");
    await othersMeasured(at + 10 * DAY, waits.id, going.id);
    await put(`snapshots/${waits.id}/i1/original`, 11);
    await put(`snapshots/${going.id}/i1/original`, 13);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?2 WHERE id = ?3").bind(
        at - DAY,
        at + DAY,
        waits.id,
      ),
      env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?2 WHERE id = ?3").bind(
        at - 2 * DAY,
        at - 1,
        going.id,
      ),
    ]);
    expect(await measureStorage(testEnv, at)).toMatchObject({ measured: 1, files: 1 });
    expect(await kept(waits.id)).toBe(11);
    expect(await row(going.id)).toBeNull();
    // What was measured for an account goes with it.
    await env.DB.prepare("UPDATE users SET removal_at = ? WHERE id = ?")
      .bind(at - 1, waits.id)
      .run();
    expect(await runRemovals(testEnv, at)).toMatchObject({ removed: 2, unfinished: 0 });
    expect(await row(waits.id)).toBeNull();
    expect(await filesUnder(`snapshots/${waits.id}/`)).toEqual([]);
  });
});

describe("room for a file", () => {
  it("is held only while the account is under the limit, by one file at a time", async () => {
    const limit = await storageLimitBytes(env.DB);
    expect(limit).toBe(10 * GB);
    const eve = await createUser("Eve");
    // Nothing is known of the account yet: there is room, and the file is counted from now.
    expect(await holdRoom(env.DB, eve.id, 1000)).toBe(true);
    expect(await row(eve.id)).toMatchObject({ measured_at: null, delta_bytes: 1000 });

    // One byte under the limit: of five files at once one finds room, and passes the limit by
    // its own size and no more.
    await measuredAs(eve.id, limit - 1);
    const held = await Promise.all(Array.from({ length: 5 }, () => holdRoom(env.DB, eve.id, 50)));
    expect(held.filter(Boolean)).toHaveLength(1);
    expect(await kept(eve.id)).toBe(limit + 49);
    expect(await holdRoom(env.DB, eve.id, 0)).toBe(false);
    // What was held for a file that was not kept is given back, and there is room again.
    await addStored(env.DB, eve.id, -50);
    expect(await holdRoom(env.DB, eve.id, 1)).toBe(true);
  });

  it("follows the admin's setting, in tenths of a gigabyte, and none at all at nothing", async () => {
    const gus = await createUser("Gus");
    await withPortalSetting("storage_gb", "0.5", async () => {
      expect(await storageLimitBytes(env.DB)).toBe(GB / 2);
      await measuredAs(gus.id, GB / 2 - 1);
      expect(await holdRoom(env.DB, gus.id, 10)).toBe(true);
      expect(await holdRoom(env.DB, gus.id, 10)).toBe(false);
    });
    // Under the limit as everyone has it, the same account has room again.
    expect(await holdRoom(env.DB, gus.id, 10)).toBe(true);
    await withPortalSetting("storage_gb", "0", async () => {
      expect(await holdRoom(env.DB, gus.id, 1)).toBe(false);
      // Also an account nothing is known of.
      const new_ = await createUser("New");
      expect(await holdRoom(env.DB, new_.id, 1)).toBe(false);
      expect(await row(new_.id)).toBeNull();
    });
    // What is stored but is no amount falls back to what everyone has by default.
    await withPortalSetting("storage_gb", "plenty", async () => {
      expect(await storageLimitBytes(env.DB)).toBe(10 * GB);
    });
  });

  it("is told to a member in one line that names no amount", () => {
    expect(NO_ROOM).not.toMatch(/\d/);
    expect(NO_ROOM).not.toMatch(/GB|gigabyte|byte|limit|euro/i);
    expect(NO_ROOM).toContain("links still save");
  });
});

describe("a library that is full", () => {
  it("refuses an upload with the line, and makes no item", async () => {
    const { id, cookie } = await createUser("Uma");
    await fill(id);
    const before = await kept(id);
    const refused = await upload(cookie, "paper.pdf", samplePaper());
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: NO_ROOM });
    const list = ItemList.parse(await (await call("/items", { cookie })).json());
    expect(list.items).toEqual([]);
    expect(await filesUnder(`snapshots/${id}/`)).toEqual([]);
    expect(await kept(id)).toBe(before);

    // With room, the same file is kept, and counted at once.
    await measuredAs(id, 0);
    const bytes = samplePaper();
    const taken = await upload(cookie, "paper.pdf", bytes);
    expect(taken.status).toBe(202);
    expect(await kept(id)).toBe(bytes.byteLength);
    await drainQueue();
    expect((await item(cookie, SaveResponse.parse(await taken.json()).id)).status).toBe("ready");
  });

  it("still saves a link, and reads it", async () => {
    const { id, cookie } = await createUser("Lin");
    await fill(id);
    const saved = await saveAndProcess(cookie, "https://shelves.example/full", PAGE);
    expect(await item(cookie, saved)).toMatchObject({ status: "ready", title: "Shelves" });
    // The page's saved copy is kept, as small as it is, and waits for the measurement.
    expect((await filesUnder(`snapshots/${id}/`)).length).toBeGreaterThan(0);
    expect(await kept(id)).toBe(await storageLimitBytes(env.DB));
  });

  it("saves a link to a file without the file, and fetches it on Retry once there is room", async () => {
    const { id, cookie } = await createUser("Pia");
    const url = "https://papers.example/queues.pdf";
    const bytes = samplePaper();
    let fetched = 0;
    const deps = files({
      [url]: () => {
        fetched++;
        return new Response(bytes, {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Length": String(bytes.byteLength),
          },
        });
      },
    });
    await fill(id);
    const saved = await save(cookie, url);
    const outcomes = await drainQueue(deps);
    // Refused at once, not tried again by the queue: there is no more room on the next try.
    expect(outcomes.map((outcome) => outcome.result)).toEqual(["ack"]);
    expect(await item(cookie, saved)).toMatchObject({ status: "failed", error: NO_ROOM });
    expect(await filesUnder(`snapshots/${id}/`)).toEqual([]);
    expect(await kept(id)).toBe(await storageLimitBytes(env.DB));

    // The member deletes something, and saves the link again: the reader's Retry.
    await measuredAs(id, 0);
    expect(await save(cookie, url)).toBe(saved);
    await drainQueue(deps);
    expect(await item(cookie, saved)).toMatchObject({ status: "ready", type: "pdf" });
    expect(fetched).toBe(2);
    expect(await kept(id)).toBe(bytes.byteLength);
  });

  it("counts a fetched file by what was stored when its server gave no size", async () => {
    const { id, cookie } = await createUser("Noa");
    const url = "https://papers.example/unsized.pdf";
    const bytes = samplePaper();
    const saved = await save(cookie, url);
    await drainQueue(
      files({
        [url]: () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(bytes);
                controller.close();
              },
            }),
            { headers: { "Content-Type": "application/pdf" } },
          ),
      }),
    );
    expect((await item(cookie, saved)).status).toBe("ready");
    expect(await kept(id)).toBe(bytes.byteLength);
  });

  it("keeps a podcast's page without its recording, and says why there is no transcript", async () => {
    const { id, cookie } = await createUser("Pod");
    const audioUrl = "https://cdn.pod.example/ep9.mp3";
    const page = `<!doctype html><html><head><title>Episode 9: Shelves</title>
      <meta property="og:audio" content="${audioUrl}"></head><body><article>
      <h1>Episode 9: Shelves</h1><p>We talk about shelves and why a full one still takes a note about a book. Then we measure one, and find that it holds less than it says.</p>
      <audio src="${audioUrl}" controls></audio></article></body></html>`;
    const audio = new TextEncoder().encode("Hello and welcome. This is episode nine.");
    const deps = files({
      [audioUrl]: () =>
        new Response(audio, {
          headers: { "Content-Type": "audio/mpeg", "Content-Length": String(audio.byteLength) },
        }),
    });
    await fill(id);
    const saved = await save(cookie, "https://pod.example/9", page);
    await drainQueue(deps);
    const media = async () =>
      ItemMedia.parse(await (await call(`/items/${saved}/media`, { cookie })).json());
    expect((await media()).transcript).toMatchObject({ status: "failed", error: NO_ROOM });
    expect(await filesUnder(`media/${id}/`)).toEqual([]);
    // The page itself is read and enriched from what it says.
    expect(await item(cookie, saved)).toMatchObject({ status: "ready", enrichment: "done" });

    // With room, asking for the transcript again fetches the recording.
    await measuredAs(id, 0);
    expect((await call(`/items/${saved}/transcript`, { method: "POST", cookie })).status).toBe(202);
    await drainQueue(deps);
    expect((await media()).transcript.status).toBe("done");
    expect(await filesUnder(`media/${id}/`)).toEqual([`media/${id}/${saved}/original`]);
    expect(await kept(id)).toBe(audio.byteLength);
  });

  it("refuses a capture's picture with the line, and makes no highlight", async () => {
    const { id, cookie } = await createUser("Cap");
    const saved = await saveAndProcess(cookie, "https://shelves.example/pictures", PAGE);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const capture = () =>
      call(`/items/${saved}/captures`, {
        method: "POST",
        cookie,
        body: JSON.stringify({
          kind: "image",
          source: "https://shelves.example/img/shelf.png",
          alt: "A shelf",
          image: { mediaType: "image/png", data: btoa(String.fromCharCode(...png)) },
        }),
      });
    await fill(id);
    const refused = await capture();
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: NO_ROOM });
    const highlights = async () =>
      ItemHighlights.parse(await (await call(`/items/${saved}/highlights`, { cookie })).json());
    expect((await highlights()).highlights).toEqual([]);
    expect(await filesUnder(`captures/${id}/`)).toEqual([]);

    await measuredAs(id, 0);
    expect((await capture()).status).toBe(201);
    expect((await highlights()).highlights).toHaveLength(1);
    expect(await kept(id)).toBe(png.byteLength);
  });

  it("has room again at once when an item is deleted for good", async () => {
    const at = Date.now();
    const { id, cookie } = await createUser("Del");
    const bytes = samplePaper();
    const taken = await upload(cookie, "to-delete.pdf", bytes);
    const uploaded = SaveResponse.parse(await taken.json()).id;
    const page = await saveAndProcess(cookie, "https://shelves.example/kept", PAGE);
    await drainQueue();
    // Measured: the upload, what was made from it, and the page's saved copy.
    await othersMeasured(at + 10 * DAY, id);
    expect(await measureStorage(testEnv, at)).toMatchObject({ measured: 1 });
    const all = await kept(id);
    const ofPage = (await env.SNAPSHOTS.list({ prefix: `snapshots/${id}/${page}/` })).objects
      .map((object) => object.size)
      .reduce((sum, size) => sum + size, 0);
    expect(all).toBeGreaterThan(bytes.byteLength + ofPage - 1);

    // Moving it to Deleted keeps its files; deleting it for good takes them off at once.
    expect((await call(`/items/${uploaded}`, { method: "DELETE", cookie })).status).toBe(204);
    expect(await kept(id)).toBe(all);
    const gone = await call(`/items/${uploaded}?permanently=true`, { method: "DELETE", cookie });
    expect(gone.status).toBe(204);
    expect(await kept(id)).toBe(ofPage);
    // The next measurement finds the same, and nothing is left to take off.
    expect(await measureStorage(testEnv, at + DAY)).toMatchObject({ measured: 1 });
    expect(await row(id)).toMatchObject({ measured_bytes: ofPage, delta_bytes: 0 });
  });
});

describe("what the admin sees and sets", () => {
  it("shows each account's stored size once measured, and marks one that has no room", async () => {
    const { id } = await createUser("Shown");
    const mine = async () => {
      const figures = await fairUseFigures(env.DB, Date.now(), { size: 100_000 });
      return figures.members.find((member) => member.id === id);
    };
    expect(await mine()).toMatchObject({ storedBytes: null, measuredAt: null, full: false });
    // A file that came before the first measurement is no figure yet.
    await addStored(env.DB, id, 700);
    expect(await mine()).toMatchObject({ storedBytes: null, measuredAt: null, full: false });
    const at = Date.now();
    await measuredAs(id, 4 * GB, at);
    await addStored(env.DB, id, 250);
    expect(await mine()).toMatchObject({ storedBytes: 4 * GB + 250, measuredAt: at, full: false });
    await fill(id);
    expect(await mine()).toMatchObject({ storedBytes: 10 * GB, full: true });
    // More was taken off than the measurement knew of: never less than nothing.
    await measuredAs(id, 10, at);
    await addStored(env.DB, id, -500);
    expect(await mine()).toMatchObject({ storedBytes: 0, full: false });
  });

  it("sets the limit with a record of what it was, and refuses what is no limit", async () => {
    const admin = await createUser("Admin of storage");
    const actor = await actorOf(env.DB, admin.id, "portal");
    const before = (await fairUseFigures(env.DB)).settings;
    expect(before.storageGb).toBe(10);
    const audit = async () =>
      (
        await env.DB.prepare(
          "SELECT action, before, after FROM admin_audit WHERE admin_id = ? ORDER BY seq",
        )
          .bind(admin.id)
          .all<{ action: string; before: string; after: string }>()
      ).results;
    for (const storageGb of [-1, 10_001, Number.NaN, "much"])
      expect(await setFairUse(env.DB, actor, { ...before, storageGb })).toMatchObject({
        status: 400,
        error: expect.stringContaining("from 0 to 10,000 gigabytes"),
      });
    expect(await audit()).toEqual([]);
    try {
      expect(await setFairUse(env.DB, actor, { ...before, storageGb: 2.5 })).toEqual({
        ...before,
        storageGb: 2.5,
      });
      expect(await storageLimitBytes(env.DB)).toBe(2.5 * GB);
    } finally {
      expect(await setFairUse(env.DB, actor, before)).toEqual(before);
    }
    const records = await audit();
    expect(records.map((record) => record.action)).toEqual(["fair-use.set", "fair-use.set"]);
    expect(JSON.parse(records[0]?.before ?? "{}")).toMatchObject({ storageGb: 10 });
    expect(JSON.parse(records[0]?.after ?? "{}")).toMatchObject({ storageGb: 2.5 });
  });

  it("counts what everyone keeps into the day's figures, and a refused file as its own kind of failure", async () => {
    const day = Date.UTC(2014, 2, 3);
    const noon = day + 12 * 3_600_000;
    const { id } = await createUser("Counted");
    const bytes = async () => {
      await rollUp(env.DB, noon, true);
      const answer = await statistics(env.DB, 1, noon);
      return {
        bytes: answer.figures.bytes?.[0] ?? 0,
        room: answer.figures["failures.room"]?.[0] ?? 0,
      };
    };
    const before = await bytes();
    await measuredAs(id, 4000);
    await addStored(env.DB, id, 321);
    const itemId = newId();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO items (id, user_id, url, title, status, created_at, updated_at) VALUES (?1, ?2, 'https://papers.example/x.pdf', 'A paper', 'failed', ?3, ?3)",
      ).bind(itemId, id, noon - 1000),
      env.DB.prepare(
        "INSERT INTO jobs (id, user_id, item_id, stage, status, error, created_at, updated_at) VALUES (?1, ?2, ?3, 'snapshot', 'failed', ?4, ?5, ?6)",
      ).bind(newId(), id, itemId, NO_ROOM, noon - 1000, noon),
    ]);
    const after = await bytes();
    expect(after.bytes - before.bytes).toBe(4321);
    expect(after.room - before.room).toBe(1);
  });
});
