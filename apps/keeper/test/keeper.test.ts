import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import removal from "../../api/src/account-removal.ts?raw";
import {
  backUp,
  type Chunk,
  FILE_PLACES,
  failure,
  type Manifest,
  manifestKey,
  type StoreManifest,
  storeManifestKey,
} from "../src/backup";
import { goneFromLibrary, REPLACED } from "../src/gone";
import { troubles } from "../src/health";
import { empty, MAY_BE_LOST, type RestoreRequest, restore, STORES_TESTED } from "../src/restore";
import { hashOf, nextRows, pack, writeRows } from "../src/rows";
import { inOrder, LEFT_OUT, readSchema, type Table } from "../src/schema";
import type { Steps } from "../src/steps";
import { inStore, useStores } from "../src/stores";

const db = env.LIBRARY_DB;
const id = () => crypto.randomUUID();
const PICTURE = new Uint8Array([0, 1, 2, 253, 254, 255]);

/** Runs each step at once and, like a Workflow, hands on only what JSON can carry. */
const atOnce: Steps = {
  do: async (_name, work) => {
    const answer = await work();
    return answer === undefined ? answer : JSON.parse(JSON.stringify(answer));
  },
};

/** The same, with every step done twice, as when its first answer was lost. */
const twice: Steps = {
  do: async (name, work) => {
    await atOnce.do(name, work);
    return atOnce.do(name, work);
  },
};

async function insert(table: string, row: Record<string, unknown>, into = db): Promise<void> {
  const names = Object.keys(row);
  await into
    .prepare(
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    )
    .bind(...Object.values(row))
    .run();
}

interface Member {
  id: string;
  item: string;
  file: string;
}

async function aMember(name: string): Promise<Member> {
  const user = id();
  const invite = id();
  const item = id();
  const at = Date.now();
  const file = `snapshots/${user}/${item}/${id()}.html`;
  await insert("invites", {
    id: invite,
    token_hash: id(),
    created_at: at,
    expires_at: at,
    used_at: at,
    used_by: user,
  });
  await insert("users", {
    id: user,
    name,
    invite_id: invite,
    created_at: at,
    updated_at: at,
    email: `${user}@example.test`,
  });
  // Two tables that point to each other.
  await db.prepare("UPDATE invites SET user_id = ? WHERE id = ?").bind(user, invite).run();
  await insert("credentials", {
    id: id(),
    user_id: user,
    // As the API keeps it: text, in a column declared as bytes.
    public_key: "pQECAyYgASFYIGZyb20tYS10ZXN0",
    counter: 7,
    created_at: at,
  });
  await insert("sessions", { token_hash: id(), user_id: user, created_at: at, expires_at: at });
  await insert("items", {
    id: item,
    user_id: user,
    url: "https://example.test/",
    title: `“Déjà vu” of ${name}\nand a second line ]`,
    status: "ready",
    reading_fraction: 0.1 + 0.2,
    created_at: at,
    updated_at: at,
  });
  await insert("snapshots", {
    id: id(),
    user_id: user,
    item_id: item,
    r2_key: file,
    capture_method: "server",
    content_hash: "hash",
    content_type: "text/html",
    size: 5,
    created_at: at,
    updated_at: at,
  });
  await env.FILES.put(file, `page of ${name}`, { httpMetadata: { contentType: "text/html" } });
  await insert("usage", {
    id: id(),
    user_id: user,
    workload: "summarize",
    priority: "normal",
    input_units: 1,
    output_units: 1,
    cost_micro_eur: 3,
    created_at: at,
  });
  await insert("changes", {
    user_id: user,
    entity: "item",
    entity_id: item,
    op: "upsert",
    fields: "{}",
    created_at: at,
  });
  await insert("search_index", {
    title: name,
    body: "words",
    user_id: user,
    kind: "item",
    target_id: item,
    item_id: item,
  });
  return { id: user, item, file };
}

/** Everything a member has in the database, by table, without what a restore changes on purpose. */
async function everythingOf(member: string, from = db): Promise<Record<string, unknown[]>> {
  const { tables } = await readSchema(db);
  const all: Record<string, unknown[]> = {};
  for (const table of tables) {
    if (!table.columns.some((c) => c.name === "user_id")) continue;
    if (table.name in LEFT_OUT || ["reembeds", "invites", "store_moves"].includes(table.name))
      continue;
    const { results } = await from
      .prepare(`SELECT * FROM "${table.name}" WHERE user_id = ?`)
      .bind(member)
      .all();
    if (results.length) all[table.name] = results.map((r) => JSON.stringify(r)).sort();
  }
  return all;
}

/** Entries of the search index that the API finds: by their number, each under its own name. */
const numbered = (member: string, from = db) =>
  from
    .prepare(
      `SELECT COUNT(*) AS n FROM search_entries e JOIN search_index s ON s.rowid = e.entry
         AND s.user_id = e.user_id AND s.kind = e.kind AND s.target_id = e.target_id
         AND s.item_id = e.item_id WHERE e.user_id = ?`,
    )
    .bind(member)
    .first("n");

async function forget(member: Member, account = true): Promise<void> {
  const { tables } = await readSchema(db);
  if (account)
    await db.prepare("UPDATE invites SET user_id = NULL WHERE user_id = ?").bind(member.id).run();
  for (const table of [...tables].reverse())
    if (table.name !== "invites" && table.columns.some((c) => c.name === "user_id"))
      await db.prepare(`DELETE FROM "${table.name}" WHERE user_id = ?`).bind(member.id).run();
  if (account) {
    await db.prepare("DELETE FROM users WHERE id = ?").bind(member.id).run();
    await db.prepare("DELETE FROM invites WHERE used_by = ?").bind(member.id).run();
  }
}

async function backup(steps = atOnce): Promise<Manifest> {
  const instance = id();
  await backUp(env, steps, instance);
  const row = await env.KEEPER.prepare("SELECT * FROM backups WHERE id LIKE ?")
    .bind(`%${instance.slice(-8)}`)
    .first<{ id: string; error: string | null; finished_at: number }>();
  expect(row).toMatchObject({ error: null });
  expect(row?.finished_at).toBeGreaterThan(0);
  const object = await env.BACKUPS.get(manifestKey(row?.id as string));
  return (await object?.json()) as Manifest;
}

async function put(request: RestoreRequest, steps = atOnce) {
  const instance = id();
  await restore(env, steps, instance, request);
  return outcome(instance);
}

const outcome = (instance: string) =>
  env.KEEPER.prepare("SELECT * FROM restores WHERE id = ?").bind(instance).first<{
    id: string;
    error: string | null;
    rows: number;
    skipped: number;
    files: number;
    finished_at: number | null;
  }>();

async function refused(request: RestoreRequest): Promise<string> {
  const instance = id();
  await expect(restore(env, atOnce, instance, request)).rejects.toThrow();
  return (await outcome(instance))?.error ?? "";
}

/** What a device knows that follows the change log from `cursor` on, starting from `known`. */
async function follow(member: string, cursor = 0, known: Record<string, object> = {}) {
  const { results } = await db
    .prepare("SELECT * FROM changes WHERE user_id = ? AND cursor > ? ORDER BY cursor")
    .bind(member, cursor)
    .all<{ cursor: number; entity: string; entity_id: string; op: string; fields: string }>();
  const things = structuredClone(known);
  for (const change of results) {
    const key = `${change.entity} ${change.entity_id}`;
    if (change.op === "delete") delete things[key];
    else things[key] = { ...things[key], ...JSON.parse(change.fields) };
  }
  return { things, cursor: results.at(-1)?.cursor ?? cursor };
}

/** Puts something else where a chunk was: the bucket's lock would refuse it, a fault would not. */
const spoil = (key: string, lines: string[]) =>
  pack(lines).then((packed) => env.BACKUPS.put(key, packed));

describe("what is in a backup", () => {
  it("is every table but those left out for a reason", async () => {
    await aMember("Ann");
    const manifest = await backup();
    const names = manifest.schema.tables.map((t) => t.name);
    expect(names).toContain("items");
    expect(names).toContain("search_index");
    for (const left of Object.keys(LEFT_OUT)) expect(names, left).toContain(left);
    expect(Object.keys(manifest.chunks).sort()).toEqual(
      names.filter((name) => !(name in LEFT_OUT)).sort(),
    );
    // The parts of the full-text index are not tables of their own.
    expect(names.filter((name) => name.startsWith("search_index"))).toEqual(["search_index"]);
  });

  it("needs no row that is left out", async () => {
    const { tables } = await readSchema(db);
    for (const table of tables)
      if (!(table.name in LEFT_OUT))
        for (const ref of table.refs)
          expect(LEFT_OUT, `${table.name} points to ${ref.table}`).not.toHaveProperty(ref.table);
  });

  it("holds no sign-in, by any table's name", async () => {
    const { tables } = await readSchema(db);
    const suspicious = tables
      .map((t) => t.name)
      .filter((name) => /session|sign_in|challenge|confirmation/.test(name));
    for (const name of suspicious) expect(LEFT_OUT, name).toHaveProperty(name);
  });

  it("gives every table a key, so that nothing is put back twice", async () => {
    const { tables } = await readSchema(db);
    for (const table of tables) {
      if (table.name === "search_index") continue;
      const { results } = await db
        .prepare(`PRAGMA table_info("${table.name}")`)
        .all<{ pk: number }>();
      expect(
        results.some((c) => c.pk > 0),
        table.name,
      ).toBe(true);
    }
  });

  it("has every place of members' files but the one for uploads under way", () => {
    const prefixes = removal.match(/FILE_PREFIXES = \[(.*?)\]/s)?.[1]?.match(/\w+/g);
    expect(prefixes?.filter((p) => p !== "incoming").sort()).toEqual([...FILE_PLACES].sort());
  });

  it("follows the files: new, changed and gone", async () => {
    const ann = await aMember("Ann");
    await backup();
    const copyOf = `files/${ann.file}`;
    const first = await env.BACKUPS.get(copyOf);
    expect(await first?.text()).toBe("page of Ann");
    expect(first?.httpMetadata?.contentType).toBe("text/html");

    // Nothing changed, nothing copied.
    await backup();
    expect((await env.BACKUPS.head(copyOf))?.uploaded).toEqual(first?.uploaded);

    await env.FILES.put(ann.file, "another page");
    await backup();
    expect(await (await env.BACKUPS.get(copyOf))?.text()).toBe("another page");

    await env.FILES.delete(ann.file);
    await backup();
    expect(await env.BACKUPS.head(copyOf)).toBeNull();
    expect(await (await env.BACKUPS.get(`gone/${ann.file}`))?.text()).toBe("another page");
  });

  it("is whole when each step was done twice", async () => {
    await aMember("Ann");
    await backup();
    const manifest = await backup(twiceButTheFirst());
    for (const chunks of Object.values(manifest.chunks))
      for (const chunk of chunks) expect(await env.BACKUPS.head(chunk.key)).not.toBeNull();
    expect(await put({ kind: "test", backup: manifest.id })).toMatchObject({ error: null });
  });
});

/** "begin" makes a row under a name of the moment, which twice in one second would be the same. */
const twiceButTheFirst = (): Steps => ({
  do: (name, work) => (name === "begin" ? atOnce : twice).do(name, work),
});

describe("the weekly test", () => {
  it("puts everything back, compares it and leaves nothing behind", async () => {
    await aMember("Ann");
    await aMember("Ben");
    const manifest = await backup();
    // By its id: one made in the same second by the test before could be the newer.
    const done = await put({ kind: "test", backup: manifest.id });
    expect(done).toMatchObject({ error: null, skipped: 0 });
    const rows = Object.values(manifest.chunks)
      .flat()
      .reduce((sum, chunk) => sum + chunk.rows, 0);
    expect(done?.rows).toBe(rows);
    expect(done?.files).toBeGreaterThan(0);
    expect((await readSchema(env.TRIAL)).tables).toEqual([]);
  });

  it("leaves no library behind when it stops half way, and runs again", async () => {
    await aMember("Ann");
    await backup();
    const stops: Steps = {
      do: (name, work) => {
        if (name === "set the counters") throw new Error("stopped");
        return atOnce.do(name, work);
      },
    };
    await expect(restore(env, stops, id(), { kind: "test" })).rejects.toThrow("stopped");
    expect((await readSchema(env.TRIAL)).tables).toEqual([]);
    // Not even that could be done, as when the Workflow itself was ended.
    const ends: Steps = {
      do: (name, work) =>
        name === "empty after a failure"
          ? Promise.reject(new Error("ended"))
          : stops.do(name, work),
    };
    await expect(restore(env, ends, id(), { kind: "test" })).rejects.toThrow("ended");
    expect((await readSchema(env.TRIAL)).tables.length).toBeGreaterThan(50);
    expect(await put({ kind: "test" })).toMatchObject({ error: null });
    expect(await put({ kind: "test" }, twiceButTheFirst())).toMatchObject({ error: null });
  });

  it("fails on a part that was changed or is missing", async () => {
    await aMember("Ann");
    const manifest = await backup();
    const chunk = manifest.chunks.items?.[0];
    if (!chunk) throw new Error("no items");
    await spoil(chunk.key, ["[1]"]);
    expect(await refused({ kind: "test", backup: manifest.id })).toContain("was changed");
    await env.BACKUPS.delete(chunk.key);
    expect(await refused({ kind: "test", backup: manifest.id })).toContain("is missing");
  });

  it("fails when a saved copy is not in the backup", async () => {
    const ann = await aMember("Ann");
    const manifest = await backup();
    await env.BACKUPS.delete(`files/${ann.file}`);
    expect(await refused({ kind: "test", backup: manifest.id })).toContain("saved copies");
    await backup();
  });

  it("says so when files left the library while their rows stayed (#839)", async () => {
    const members = [];
    for (let n = 0; n <= MAY_BE_LOST; n++) members.push(await aMember(`Member ${n}`));
    const manifest = await backup();
    const files = members.map((member) => member.file);
    await env.FILES.delete(files);
    const night = await backup();
    const row = await env.KEEPER.prepare("SELECT files_gone, files_lost FROM backups WHERE id = ?")
      .bind(night.id)
      .first();
    expect(row).toEqual({ files_gone: files.length, files_lost: files.length });
    expect(await troubles(env, Date.now())).toContainEqual({ what: "files" });
    // Their copies are all there, in `gone/`: the backup is good, and the library is not.
    for (const { id } of [manifest, night])
      expect(await refused({ kind: "test", backup: id })).toContain("restore of files");
    await put({ kind: "files" });
    expect(await troubles(env, Date.now() + 1)).not.toContainEqual({ what: "files" });
    expect(await put({ kind: "test", backup: night.id })).toMatchObject({ error: null });
  });

  it("says nothing of files whose rows went with them", async () => {
    const members = [];
    for (let n = 0; n <= MAY_BE_LOST; n++) members.push(await aMember(`Member ${n}`));
    // What was heard so far of a recording is deleted once its transcript is whole.
    const passing = `renditions/${members[0]?.id}/${members[0]?.item}/transcript.partial.json`;
    await env.FILES.put(passing, "{}");
    const before = await backup();
    // An account that is being deleted loses its files first, and its rows in a later run.
    const leaves = await aMember("Dee");
    await backup();
    await db.prepare("UPDATE users SET removal_at = 1 WHERE id = ?").bind(leaves.id).run();
    await env.FILES.delete([passing, leaves.file, ...members.map((member) => member.file)]);
    for (const { item } of members) {
      await db.prepare("DELETE FROM snapshots WHERE item_id = ?").bind(item).run();
      await db.prepare("DELETE FROM items WHERE id = ?").bind(item).run();
    }
    // Also in the test of a day on which they were still there.
    expect(await put({ kind: "test", backup: before.id })).toMatchObject({ error: null });
    const night = await backup();
    const row = await env.KEEPER.prepare("SELECT files_gone, files_lost FROM backups WHERE id = ?")
      .bind(night.id)
      .first();
    expect(row).toEqual({ files_gone: members.length + 2, files_lost: 0 });
  });

  it("takes no day whose files could not be copied", async () => {
    await aMember("Ann");
    await backup();
    const breaks: Steps = {
      do: (name, work) => {
        if (name.startsWith("files ")) throw new Error("R2 is away");
        return atOnce.do(name, work);
      },
    };
    await expect(backUp(env, breaks, id())).rejects.toThrow("R2 is away");
    const broken = await env.KEEPER.prepare(
      "SELECT id FROM backups WHERE error LIKE '%R2 is away%'",
    ).first<{ id: string }>();
    expect(await env.BACKUPS.head(manifestKey(broken?.id as string))).toBeNull();
    expect(await refused({ kind: "test", backup: broken?.id as string })).toContain(
      "no finished backup",
    );
  });

  it("leaves out a row whose parent went while the backup ran, and says so", async () => {
    const ann = await aMember("Ann");
    const goes: Steps = {
      do: async (name, work) => {
        const answer = await atOnce.do(name, work);
        // Its rows are in the backup by now, and the item they point to is not yet.
        if (/ snapshots 1$/.test(name)) {
          await db.prepare("DELETE FROM snapshots WHERE item_id = ?").bind(ann.item).run();
          await db.prepare("DELETE FROM items WHERE id = ?").bind(ann.item).run();
        }
        return answer;
      },
    };
    const manifest = await backup(goes);
    expect(await put({ kind: "test", backup: manifest.id })).toMatchObject({
      error: null,
      skipped: 1,
    });
  });
});

describe("one member", () => {
  it("comes back whole after the account was deleted, and nobody else is touched", async () => {
    const ann = await aMember("Ann");
    const ben = await aMember("Ben");
    const before = await everythingOf(ann.id);
    expect(Object.keys(before).length).toBeGreaterThan(5);
    const benBefore = await everythingOf(ben.id);
    await backup();
    await forget(ann);
    await env.FILES.delete(ann.file);
    // The next day's backup no longer has the account, and has moved the file.
    const { id: first } = await backupsNewest(1);
    await backup();
    expect(await everythingOf(ann.id)).toEqual({});

    const back = { kind: "member", member: ann.id, backup: first } as const;
    // Its member was told that it is gone.
    expect(await refused(back)).toContain("only when its member asks");
    expect(await everythingOf(ann.id)).toEqual({});
    const done = await put({ ...back, deleted: true });
    expect(done).toMatchObject({ error: null, skipped: 0, files: 1 });
    expect(await everythingOf(ann.id)).toEqual(before);
    expect(await everythingOf(ben.id)).toEqual(benBefore);
    expect(await (await env.FILES.get(ann.file))?.text()).toBe("page of Ann");
    const account = await db
      .prepare("SELECT paused_at, paused_by, removal_at FROM users WHERE id = ?")
      .bind(ann.id)
      .first<{ paused_at: number }>();
    expect(account).toMatchObject({ paused_by: "admin", removal_at: null });
    expect(account?.paused_at).toBeGreaterThan(0);
    // Nobody is signed in, and the vectors are asked for.
    expect(
      await db.prepare("SELECT 1 FROM sessions WHERE user_id = ?").bind(ann.id).first(),
    ).toBeNull();
    expect(
      await db
        .prepare("SELECT model, finished_at FROM reembeds WHERE user_id = ?")
        .bind(ann.id)
        .first(),
    ).toEqual({ model: "", finished_at: null });

    // A second time changes nothing.
    expect(await put(back)).toMatchObject({
      files: 0,
    });
    expect(await everythingOf(ann.id)).toEqual(before);
  });

  it("gets back what is missing and keeps what is newer", async () => {
    const ann = await aMember("Ann");
    const manifest = await backup();
    await db.prepare("DELETE FROM snapshots WHERE user_id = ?").bind(ann.id).run();
    await db.prepare("UPDATE items SET title = 'Newer' WHERE id = ?").bind(ann.item).run();
    await put({ kind: "member", member: ann.id, backup: manifest.id });
    const now = await everythingOf(ann.id);
    expect(now.snapshots).toHaveLength(1);
    expect(now.items?.[0]).toContain("Newer");
    expect(now.search_index).toHaveLength(1);
    expect(await numbered(ann.id)).toBe(1);
  });

  it("gets nothing back in a table that is about to be dropped (decision 1910)", async () => {
    const ann = await aMember("Ann");
    await insert("bulletin_entries", {
      id: id(),
      user_id: ann.id,
      kind: "insight",
      body: "From before",
      refs: "[]",
      created_at: 1,
      updated_at: 1,
    });
    // As a backup from before the tables were emptied, which is still a good one.
    const manifest = await backup();
    expect(manifest.chunks.bulletin_entries).toHaveLength(1);
    await db.prepare("DELETE FROM bulletin_entries").run();
    await db.prepare("DELETE FROM snapshots WHERE user_id = ?").bind(ann.id).run();
    await put({ kind: "member", member: ann.id, backup: manifest.id });
    const now = await everythingOf(ann.id);
    expect(now.snapshots).toHaveLength(1);
    expect(now.bulletin_entries).toBeUndefined();
  });

  it("gets the library of that day in place of a damaged one, which is kept", async () => {
    const ann = await aMember("Ann");
    const before = await everythingOf(ann.id);
    const manifest = await backup();
    await db.prepare("UPDATE items SET title = 'Damaged' WHERE id = ?").bind(ann.item).run();
    const added = id();
    await insert("usage", {
      id: added,
      user_id: ann.id,
      workload: "summarize",
      priority: "normal",
      input_units: 1,
      output_units: 1,
      cost_micro_eur: 9,
      created_at: 1,
    });
    const later = id();
    await insert("items", {
      id: later,
      user_id: ann.id,
      url: "https://example.test/later",
      status: "ready",
      created_at: 1,
      updated_at: 1,
    });
    await insert("changes", {
      user_id: ann.id,
      entity: "item",
      entity_id: later,
      op: "upsert",
      fields: "{}",
      created_at: 1,
    });
    const done = await put({ kind: "member", member: ann.id, backup: manifest.id, replace: true });
    const { usage, changes: _, ...now } = await everythingOf(ann.id);
    const { usage: usageBefore, changes: __, ...rest } = before;
    expect(now).toEqual(rest);
    // A passkey's key is the text it was, or the passkey is refused (decision 1163).
    expect(
      await db
        .prepare("SELECT typeof(public_key) AS kind FROM credentials WHERE user_id = ?")
        .bind(ann.id)
        .first(),
    ).toEqual({ kind: "text" });
    // What was spent stays spent.
    expect(usage).toHaveLength((usageBefore?.length ?? 0) + 1);

    // And back again, by the whole name of what was set aside.
    await put({
      kind: "member",
      member: ann.id,
      backup: `${done?.id}-before`,
      replace: true,
    });
    const again = JSON.stringify((await everythingOf(ann.id)).items);
    expect(again).toContain("Damaged");
    expect(again).toContain(later);
  });

  it("is refused when nobody by that id was there, and what was set aside is never the newest", async () => {
    expect(await refused({ kind: "member", member: id() })).toContain("not in that backup");
    expect(await refused({ kind: "member" })).toContain("which member");
    expect(await refused({ kind: "test", backup: "1999" })).toContain("no finished backup");
  });

  it("gets back every file the bucket lost, also after the night that found them missing", async () => {
    const ann = await aMember("Ann");
    // Two pictures captured with a highlight each; one highlight was deleted since.
    const at = Date.now();
    const capture = async (deleted: number | null) => {
      const highlight = id();
      const key = `captures/${ann.id}/${ann.item}/${highlight}`;
      await insert("highlights", {
        id: highlight,
        user_id: ann.id,
        item_id: ann.item,
        kind: "image",
        quote: "",
        prefix: "",
        suffix: "",
        media_key: key,
        media_type: "image/png",
        created_at: at,
        updated_at: at,
        deleted_at: deleted,
      });
      await env.FILES.put(key, PICTURE);
      return key;
    };
    const kept = await capture(null);
    const deleted = await capture(at);
    await backup();
    await env.FILES.delete([ann.file, kept, deleted]);
    await backup();
    expect(await env.BACKUPS.head(`files/${ann.file}`)).toBeNull();
    // Of everybody, and nobody named.
    await put({ kind: "files" });
    expect(await (await env.FILES.get(ann.file))?.text()).toBe("page of Ann");
    expect(await env.FILES.head(kept)).not.toBeNull();
    expect(await env.FILES.head(deleted)).toBeNull();
  });

  it("does not bring back a file whose item its member deleted", async () => {
    const ann = await aMember("Ann");
    await backup();
    await env.FILES.delete(ann.file);
    await db.prepare("DELETE FROM snapshots WHERE item_id = ?").bind(ann.item).run();
    await db.prepare("DELETE FROM items WHERE id = ?").bind(ann.item).run();
    expect(await put({ kind: "files", member: ann.id })).toMatchObject({ files: 0 });
    const ben = await aMember("Ben");
    await backup();
    await env.FILES.delete(ben.file);
    expect(await put({ kind: "files", member: ben.id })).toMatchObject({ files: 1 });
    expect(await env.FILES.head(ben.file)).not.toBeNull();
  });
});

const backupsNewest = async (n: number) =>
  (
    await env.KEEPER.prepare("SELECT id FROM backups ORDER BY rowid DESC LIMIT ?")
      .bind(n)
      .all<{ id: string }>()
  ).results[n - 1] as { id: string };

describe("devices that follow the change log", () => {
  const log = (member: string, entityId: string, op: string, fields: object) =>
    insert("changes", {
      user_id: member,
      entity: "item",
      entity_id: entityId,
      op,
      fields: JSON.stringify(fields),
      created_at: 1,
    });

  it("hear of what came back, and keep what is newer", async () => {
    const ann = await aMember("Ann");
    const lost = id();
    const at = { user_id: ann.id, status: "ready", created_at: 1, updated_at: 1 };
    await insert("items", { ...at, id: lost, url: "https://example.test/lost", title: "Lost" });
    await log(ann.id, lost, "upsert", { title: "Lost" });
    await log(ann.id, ann.item, "upsert", { title: "Older" });
    const manifest = await backup();
    // Lost with a line in the log, so that a device dropped it too.
    await db.prepare("DELETE FROM items WHERE id = ?").bind(lost).run();
    await log(ann.id, lost, "delete", {});
    await log(ann.id, ann.item, "upsert", { title: "Newer" });
    const device = await follow(ann.id);
    expect(device.things).not.toHaveProperty([`item ${lost}`]);

    await put({ kind: "member", member: ann.id, backup: manifest.id, deleted: true });
    const { things } = await follow(ann.id, device.cursor, device.things);
    expect(things[`item ${lost}`]).toEqual({ title: "Lost" });
    expect(things[`item ${ann.item}`]).toEqual({ title: "Newer" });
    expect((await follow(ann.id)).things).toEqual(things);
  });

  it("end with that day's library when it was replaced", async () => {
    const ann = await aMember("Ann");
    await log(ann.id, ann.item, "upsert", { title: "That day" });
    const manifest = await backup();
    const that = await follow(ann.id);
    const later = id();
    const at = { user_id: ann.id, status: "ready", created_at: 1, updated_at: 1 };
    await insert("items", { ...at, id: later, url: "https://example.test/later", title: "Later" });
    await log(ann.id, later, "upsert", { title: "Later" });
    await log(ann.id, ann.item, "upsert", { title: "Damaged", page: 3 });
    const device = await follow(ann.id);

    await put({ kind: "member", member: ann.id, backup: manifest.id, replace: true });
    const after = await follow(ann.id, device.cursor, device.things);
    expect(after.things).toEqual(that.things);
    // And so does a new device, which reads the log from its start.
    expect((await follow(ann.id)).things).toEqual(that.things);
  });
});

describe("what opens an account, or a page of it, to somebody", () => {
  const identity = (ann: Member) => ({
    id: id(),
    user_id: ann.id,
    provider: "google",
    subject: id(),
    created_at: 1,
  });
  const passkey = (ann: Member) => ({
    id: id(),
    user_id: ann.id,
    public_key: "pQECAyYgASFYIA",
    counter: 0,
    created_at: 2,
  });
  /** An account with every one of them, and what they are called. */
  async function open(name: string) {
    const ann = await aMember(name);
    await insert("identities", identity(ann));
    await insert("push_devices", {
      id: id(),
      user_id: ann.id,
      endpoint: `https://push.test/${id()}`,
      p256dh: "",
      auth: "",
      time_zone: "UTC",
      name: "Phone",
      created_at: 1,
    });
    await insert("push_sends", { user_id: ann.id, last_push_at: 1 });
    const share = id();
    await insert("reports", {
      id: share,
      user_id: ann.id,
      item_id: ann.item,
      note: "what is wrong",
      activity_id: id(),
      created_at: 1,
      updated_at: 1,
      expires_at: Date.now() + 1e9,
    });
    await insert("report_marks", { id: share, user_id: ann.id, expires_at: Date.now() + 1e9 });
    return ann;
  }
  const CLOSED = ["credentials", "identities", "push_devices", "push_sends"];
  const SHARED = ["reports", "report_marks"];
  // Nobody opens these pages, which is a trouble of its own after three days (health.test.ts).
  afterEach(async () => {
    for (const table of SHARED) await db.prepare(`DELETE FROM ${table}`).run();
  });
  async function close(ann: Member) {
    for (const table of [...CLOSED, ...SHARED])
      await db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(ann.id).run();
  }
  const counts = async (ann: Member, from = db) => {
    const found: Record<string, number> = {};
    for (const table of [...CLOSED, ...SHARED])
      found[table] =
        (
          await from
            .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
            .bind(ann.id)
            .first<{ n: number }>()
        )?.n ?? 0;
    return found;
  };
  const NONE = Object.fromEntries([...CLOSED, ...SHARED].map((table) => [table, 0]));

  it.each([false, true])("stays as its member left it (replace: %s)", async (replace) => {
    const ann = await open("Ann");
    const manifest = await backup();
    await close(ann);
    const added = passkey(ann);
    await insert("credentials", added);
    await db.prepare("DELETE FROM snapshots WHERE user_id = ?").bind(ann.id).run();
    const asked = { kind: "member", member: ann.id, backup: manifest.id, replace } as const;
    expect(await put(asked)).toMatchObject({ error: null, skipped: 0 });
    expect(await counts(ann)).toEqual({ ...NONE, credentials: 1 });
    expect(
      await db.prepare("SELECT id FROM credentials WHERE user_id = ?").bind(ann.id).first(),
    ).toEqual({ id: added.id });
    expect((await everythingOf(ann.id)).snapshots).toHaveLength(1);
  });

  it("ends an open share when the library it is of is replaced", async () => {
    const ann = await open("Ann");
    const manifest = await backup();
    const asked = { kind: "member", member: ann.id, backup: manifest.id } as const;
    await put(asked);
    expect(await counts(ann)).toMatchObject({ reports: 1, report_marks: 1 });
    expect(await put({ ...asked, replace: true })).toMatchObject({ error: null });
    expect(await counts(ann)).toMatchObject({ credentials: 1, reports: 0, report_marks: 0 });
  });

  it("comes back with an account that was gone, without its shares", async () => {
    const ann = await open("Ann");
    const manifest = await backup();
    await forget(ann);
    const asked = { kind: "member", member: ann.id, backup: manifest.id, deleted: true } as const;
    expect(await put(asked)).toMatchObject({ error: null });
    expect(await counts(ann)).toEqual({
      ...NONE,
      ...Object.fromEntries(CLOSED.map((table) => [table, 1])),
    });
    expect(
      await db.prepare("SELECT public_key FROM credentials WHERE user_id = ?").bind(ann.id).first(),
    ).toEqual({ public_key: "pQECAyYgASFYIGZyb20tYS10ZXN0" });
  });

  it("is the newest backup's when everything comes back from an older day", async () => {
    const ann = await open("Ann");
    const manifest = await backup();
    await close(ann);
    const added = passkey(ann);
    await insert("credentials", added);
    // Joined since: not among that day's accounts, and so neither are their sign-ins.
    const ben = await open("Ben");
    // Two pages shared since: one of that day, and one that was saved after it.
    const later = id();
    const at = { user_id: ann.id, created_at: 1, updated_at: 1 };
    await insert("items", { ...at, id: later, url: "https://example.test/new", status: "ready" });
    for (const item of [ann.item, later])
      await insert("reports", {
        ...at,
        id: id(),
        item_id: item,
        activity_id: id(),
        expires_at: Date.now() + 1e9,
      });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await backup();
    const into = async (request: Partial<RestoreRequest>) => {
      await empty(env.TRIAL);
      await env.TRIAL.batch(manifest.schema.sql.map((sql) => env.TRIAL.prepare(sql)));
      const instance = id();
      await restore({ ...env, LIBRARY_DB: env.TRIAL }, atOnce, instance, {
        kind: "database",
        backup: manifest.id,
        ...request,
      });
      expect(await outcome(instance)).toMatchObject({ error: null, skipped: 0 });
      return { ann: await counts(ann, env.TRIAL), ben: await counts(ben, env.TRIAL) };
    };
    expect(await into({})).toEqual({
      ann: { ...NONE, credentials: 1, reports: 1 },
      ben: NONE,
    });
    expect(
      await env.TRIAL.prepare("SELECT id FROM credentials WHERE user_id = ?").bind(ann.id).first(),
    ).toEqual({ id: added.id });
    // When the deletion was the damage, the day is taken as it was.
    expect((await into({ deleted: true })).ann).toMatchObject({ identities: 1, push_devices: 1 });
    await empty(env.TRIAL);
  });
});

describe("what was deleted for good since", () => {
  /** Another item, with a highlight. */
  async function another(ann: Member) {
    const at = Date.now();
    const own = { user_id: ann.id, created_at: at, updated_at: at };
    const [item, highlight] = [id(), id()];
    await insert("items", {
      ...own,
      id: item,
      url: "https://example.test/private",
      title: "Private",
      status: "ready",
    });
    await insert("highlights", {
      ...own,
      id: highlight,
      item_id: item,
      quote: "secret",
      prefix: "",
      suffix: "",
    });
    await insert("search_index", {
      title: "Private",
      body: "secret",
      user_id: ann.id,
      kind: "item",
      target_id: item,
      item_id: item,
    });
    return { item, highlight };
  }
  const logged = (ann: Member, entity: string, entityId: string, op: string) =>
    insert("changes", {
      user_id: ann.id,
      entity,
      entity_id: entityId,
      op,
      fields: "{}",
      created_at: Date.now(),
    });
  /** As the API does it: marked, logged, and then the rows go (`deletion.ts`). */
  async function purge(ann: Member, own: Awaited<ReturnType<typeof another>>) {
    await logged(ann, "highlight", own.highlight, "delete");
    await logged(ann, "item", own.item, "delete");
    await db.prepare("DELETE FROM highlights WHERE id = ?").bind(own.highlight).run();
    await db.prepare("DELETE FROM search_index WHERE target_id = ?").bind(own.item).run();
    await db.prepare("DELETE FROM items WHERE id = ?").bind(own.item).run();
  }

  it.each([false, true])("does not come back with a member (replace: %s)", async (replace) => {
    const ann = await aMember("Ann");
    const own = await another(ann);
    // This one only waits in Deleted: it is not gone.
    const waits = await another(ann);
    const manifest = await backup();
    await purge(ann, own);
    await logged(ann, "item", waits.item, "delete");
    await db.prepare("UPDATE items SET deleted_at = 1 WHERE id = ?").bind(waits.item).run();
    await db.prepare("DELETE FROM snapshots WHERE user_id = ?").bind(ann.id).run();

    const asked = { kind: "member", member: ann.id, backup: manifest.id, replace } as const;
    expect(await put(asked)).toMatchObject({ error: null });
    const now = await everythingOf(ann.id);
    expect(now.snapshots).toHaveLength(1);
    expect(now.items).toHaveLength(2);
    expect(now.highlights).toHaveLength(1);
    expect(now.search_index).toHaveLength(2);
    expect(await numbered(ann.id)).toBe(2);
    expect(JSON.stringify({ ...now, changes: [] })).not.toContain(own.item);
    expect(JSON.stringify(now)).toContain(waits.item);
    // Its ids are not kept with the keeper either.
    expect(await env.KEEPER.prepare("SELECT COUNT(*) AS n FROM gone").first()).toEqual({ n: 0 });

    // Unless its member asks.
    await put({ ...asked, deleted: true });
    expect((await everythingOf(ann.id)).items).toHaveLength(3);
  });

  it("does not come back with everything, from a day before it", async () => {
    const ann = await aMember("Ann");
    const own = await another(ann);
    const waits = await another(ann);
    const ben = await aMember("Ben");
    const carl = await aMember("Carl");
    const manifest = await backup();
    await purge(ann, own);
    await logged(ann, "item", waits.item, "delete");
    await forget(ben);
    // Asked for after that backup: the account must not open again.
    await db
      .prepare("UPDATE users SET paused_at = 5, paused_by = 'member', removal_at = 9 WHERE id = ?")
      .bind(carl.id)
      .run();
    // The next backup knows all of it. An id begins with its second, and the newest is the last.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await backup();

    const into = async (request: Partial<RestoreRequest>) => {
      await empty(env.TRIAL);
      await env.TRIAL.batch(manifest.schema.sql.map((sql) => env.TRIAL.prepare(sql)));
      const instance = id();
      await restore({ ...env, LIBRARY_DB: env.TRIAL }, atOnce, instance, {
        kind: "database",
        backup: manifest.id,
        ...request,
      });
      expect(await outcome(instance)).toMatchObject({ error: null });
      const count = async (table: string, column: string, value: string) =>
        (
          await env.TRIAL.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`)
            .bind(value)
            .first<{ n: number }>()
        )?.n;
      return {
        gone: await count("items", "id", own.item),
        waits: await count("items", "id", waits.item),
        ben: (await count("users", "id", ben.id)) ?? 0,
        benItems: await count("items", "user_id", ben.id),
        carl: await env.TRIAL.prepare("SELECT paused_at, removal_at FROM users WHERE id = ?")
          .bind(carl.id)
          .first(),
      };
    };
    expect(await into({})).toEqual({
      gone: 0,
      waits: 1,
      ben: 0,
      benItems: 0,
      carl: { paused_at: 5, removal_at: 9 },
    });
    expect(await into({ deleted: true })).toMatchObject({ gone: 1, ben: 1, benItems: 1 });
    await empty(env.TRIAL);
  });
});

it("looks for what was deleted for good a page at a time", async () => {
  const member = crypto.randomUUID();
  const line = (id: string, op: string, fields = "{}") =>
    env.LIBRARY_DB.prepare(
      "INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) VALUES (?, 'items', ?, ?, ?, 1)",
    ).bind(member, id, op, fields);
  const invite = crypto.randomUUID();
  await env.LIBRARY_DB.batch([
    env.LIBRARY_DB.prepare(
      "INSERT INTO invites (id, token_hash, email, created_at, expires_at) VALUES (?1, ?1, ?1, 1, 2)",
    ).bind(invite),
    env.LIBRARY_DB.prepare(
      "INSERT INTO users (id, email, name, invite_id, created_at, updated_at) VALUES (?1, ?1, 'M', ?2, 1, 1)",
    ).bind(member, invite),
    ...["a", "b", "c", "d", "e"].map((id) => line(id, "upsert")),
    ...["a", "c", "e"].map((id) => line(id, "delete")),
    line("d", "delete", REPLACED),
    // Deleted by its line, and there all the same.
    line(member, "delete"),
  ]);
  const { tables } = await readSchema(env.LIBRARY_DB);
  const pages: (string | null)[] = [];
  for (let after: string | null = ""; after !== null; pages.push(after))
    after = await goneFromLibrary(env.KEEPER, env.LIBRARY_DB, tables, "paged", member, after, 2);
  expect(pages.length).toBeGreaterThan(2);
  const { results } = await env.KEEPER.prepare(
    "SELECT id FROM gone WHERE restore_id = 'paged' ORDER BY id",
  ).all<{ id: string }>();
  expect(results.map((r) => r.id)).toEqual(["a", "c", "e"]);
});

describe("a library in a store of its own", () => {
  const stores = env.STORES;
  const moved: string[] = [];
  afterEach(async () => {
    useStores(null);
    // The tests after this one have no stores to ask.
    for (const member of moved.splice(0))
      await db.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(member).run();
  });

  /** As the mover will: the library's rows go to the store, and the account says where they are. */
  async function move(member: Member): Promise<void> {
    const { tables } = await readSchema(db);
    const library = tables.filter(
      (t) => inStore(t.name) && t.columns.some((c) => c.name === "user_id"),
    );
    await stores
      .prepare(
        "INSERT OR IGNORE INTO invites (id, token_hash, created_at, expires_at) VALUES ('store', '', 0, 0)",
      )
      .run();
    await stores
      .prepare(
        "INSERT OR IGNORE INTO users (id, name, invite_id, created_at, updated_at) VALUES (?, '', 'store', 0, 0)",
      )
      .bind(member.id)
      .run();
    for (const table of library) {
      const { results } = await db
        .prepare(`SELECT * FROM "${table.name}" WHERE user_id = ?`)
        .bind(member.id)
        .all<Record<string, unknown>>();
      // A store numbers its own change log. Here every store is one database, so each library's
      // lines get numbers no other's has.
      const base = Date.now() * 1000;
      for (const [n, row] of results.entries())
        await insert(
          `"${table.name}"`,
          table.name === "changes" ? { ...row, cursor: base + n } : row,
          stores,
        );
    }
    for (const table of [...library].reverse())
      await db.prepare(`DELETE FROM "${table.name}" WHERE user_id = ?`).bind(member.id).run();
    await db.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(member.id).run();
    moved.push(member.id);
    useStores(() => stores);
  }
  const inDatabase = async (member: string) =>
    Object.keys(await everythingOf(member)).filter((table) => inStore(table));
  const storeCopy = async (backup: string, member: string) =>
    (await (await env.BACKUPS.get(storeManifestKey(backup, member)))?.json()) as
      | StoreManifest
      | undefined;
  /** The last backup, however it ended. */
  async function night() {
    const instance = id();
    await backUp(env, atOnce, instance);
    const row = await env.KEEPER.prepare("SELECT * FROM backups WHERE id LIKE ?")
      .bind(`%${instance.slice(-8)}`)
      .first<{ id: string; error: string | null; finished_at: number | null }>();
    const object = await env.BACKUPS.get(manifestKey(row?.id as string));
    return { row, manifest: (await object?.json()) as Manifest };
  }

  it("is copied each night beside the database, and put back into its store alone", async () => {
    const ann = await aMember("Ann");
    const ben = await aMember("Ben");
    const cat = await aMember("Cat");
    await move(ann);
    await move(ben);
    const before = await everythingOf(ann.id, stores);
    expect(Object.keys(before)).toEqual(expect.arrayContaining(["items", "snapshots", "changes"]));
    expect(await inDatabase(ann.id)).toEqual([]);
    const benBefore = await everythingOf(ben.id, stores);
    const catBefore = await everythingOf(cat.id);

    const manifest = await backup();
    expect(manifest.stores).toEqual({ copied: 2, failed: 0 });
    const copy = await storeCopy(manifest.id, ann.id);
    expect(copy?.member).toBe(ann.id);
    expect(copy?.chunks.items?.[0]?.rows).toBe(1);
    // Every part of it is under the store's own name.
    for (const chunk of Object.values(copy?.chunks ?? {}).flat())
      expect(chunk.key.startsWith(`db/${manifest.id}/stores/${ann.id}/`)).toBe(true);

    await stores.prepare("DELETE FROM snapshots WHERE user_id = ?").bind(ann.id).run();
    await stores.prepare("DELETE FROM search_index WHERE user_id = ?").bind(ann.id).run();
    const done = await put({ kind: "member", member: ann.id, backup: manifest.id });
    expect(done).toMatchObject({ error: null, skipped: 0 });
    expect(await everythingOf(ann.id, stores)).toEqual(before);
    expect(await numbered(ann.id, stores)).toBe(1);
    // Nothing of the library went to the database, and nobody else was touched.
    expect(await inDatabase(ann.id)).toEqual([]);
    expect(await everythingOf(ben.id, stores)).toEqual(benBefore);
    expect(await everythingOf(cat.id)).toEqual(catBefore);
  });

  it("gets that day's library in place of a damaged one, which is kept", async () => {
    const ann = await aMember("Ann");
    await move(ann);
    const before = await everythingOf(ann.id, stores);
    const manifest = await backup();
    await stores.prepare("UPDATE items SET title = 'damaged' WHERE user_id = ?").bind(ann.id).run();
    const done = await put({
      kind: "member",
      member: ann.id,
      backup: manifest.id,
      replace: true,
    });
    expect(done).toMatchObject({ error: null });
    const now = await everythingOf(ann.id, stores);
    expect(now.items).toEqual(before.items);
    expect(now.snapshots).toEqual(before.snapshots);
    expect(await inDatabase(ann.id)).toEqual([]);
    // What was there is beside the restore, read from the store.
    const kept = (await (
      await env.BACKUPS.get(manifestKey(`${done?.id}-before`))
    )?.json()) as Manifest;
    const lines = await Promise.all(
      (kept.chunks.items ?? []).map(async (chunk) =>
        new Response(
          (await env.BACKUPS.get(chunk.key))?.body?.pipeThrough(new DecompressionStream("gzip")),
        ).text(),
      ),
    );
    expect(lines.join("")).toContain("damaged");
  });

  it("comes back with an account that was deleted, into its store", async () => {
    const ann = await aMember("Ann");
    await move(ann);
    const before = await everythingOf(ann.id, stores);
    const manifest = await backup();
    await forget(ann);
    for (const table of Object.keys(before).reverse())
      await stores.prepare(`DELETE FROM "${table}" WHERE user_id = ?`).bind(ann.id).run();
    moved.splice(0);

    const done = await put({
      kind: "member",
      member: ann.id,
      backup: manifest.id,
      deleted: true,
    });
    expect(done).toMatchObject({ error: null, skipped: 0 });
    moved.push(ann.id);
    expect(
      await db.prepare("SELECT store FROM users WHERE id = ?").bind(ann.id).first("store"),
    ).toBe("own");
    expect(await everythingOf(ann.id, stores)).toEqual(before);
    expect(await inDatabase(ann.id)).toEqual([]);
  });

  it("is left in its store when the whole database comes back from a day before it moved", async () => {
    const ann = await aMember("Ann");
    const ben = await aMember("Ben");
    // That day both libraries were in the database, and hers was on its way to her store.
    await env.LIBRARY_DB.batch([
      env.LIBRARY_DB.prepare(
        "INSERT INTO store_moves (user_id, state, asked_at) VALUES (?, 'copying', 1)",
      ).bind(ann.id),
      env.LIBRARY_DB.prepare("UPDATE users SET store = 'moving' WHERE id = ?").bind(ann.id),
    ]);
    const manifest = await backup();
    await env.LIBRARY_DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(ann.id).run();
    const annThen = Object.keys(await everythingOf(ann.id)).filter((table) => inStore(table));
    expect(annThen).toContain("items");
    await move(ann);
    // In her store she then deleted something for good.
    await stores.prepare("DELETE FROM search_index WHERE user_id = ?").bind(ann.id).run();
    const inHerStore = await everythingOf(ann.id, stores);
    // The night after, her store was copied: the newest backup knows there is one.
    await backup();

    // The database is lost and comes back from that day. Her store says it holds her library.
    await empty(env.TRIAL);
    await env.TRIAL.batch(manifest.schema.sql.map((sql) => env.TRIAL.prepare(sql)));
    const asked: string[] = [];
    useStores(
      () => stores,
      (member) => {
        asked.push(member);
        return member === ann.id;
      },
    );
    const instance = id();
    await restore({ ...env, LIBRARY_DB: env.TRIAL }, atOnce, instance, {
      kind: "database",
      backup: manifest.id,
    });
    expect(await outcome(instance)).toMatchObject({ error: null, skipped: 0 });
    expect(asked).toContain(ann.id);
    expect(asked).toContain(ben.id);
    const storeOf = (member: string) =>
      env.TRIAL.prepare("SELECT store FROM users WHERE id = ?").bind(member).first("store");
    // Her account is back and says where her library is; none of its rows is in the database,
    // so nothing she deleted there since came back, and her store was not written to.
    expect(await storeOf(ann.id)).toBe("own");
    expect(
      Object.keys(await everythingOf(ann.id, env.TRIAL)).filter((table) => inStore(table)),
    ).toEqual([]);
    expect(await everythingOf(ann.id, stores)).toEqual(inHerStore);
    // The move that day's backup holds as open has ended: nothing goes on copying.
    const moveThen = await env.TRIAL.prepare(
      "SELECT state, ended_at FROM store_moves WHERE user_id = ?",
    )
      .bind(ann.id)
      .first<{ state: string; ended_at: number | null }>();
    expect(moveThen?.state).toBe("done");
    expect(moveThen?.ended_at).toBeGreaterThan(0);
    // His is in the database, whole, as that day.
    expect(await storeOf(ben.id)).toBe("shared");
    expect(await everythingOf(ben.id, env.TRIAL)).toEqual(await everythingOf(ben.id));
    expect(await numbered(ben.id, env.TRIAL)).toBe(1);
    await empty(env.TRIAL);

    // A store that cannot be asked is not a reason to stop: the newest backup answers for it.
    // It holds a copy of her store and none of his, so hers is left where it is.
    await env.TRIAL.batch(manifest.schema.sql.map((sql) => env.TRIAL.prepare(sql)));
    useStores(
      () => stores,
      () => {
        throw new Error("the store is away");
      },
    );
    const again = id();
    await restore({ ...env, LIBRARY_DB: env.TRIAL }, atOnce, again, {
      kind: "database",
      backup: manifest.id,
    });
    // It is put back, and the restore says beside it how many stores did not answer that the
    // newest backup knows nothing of either, Ben's among them. Ann's is asked three times first.
    expect((await outcome(again))?.error).toMatch(
      /^stores that could not be asked whether a library lives in them: [1-9]\d*$/,
    );
    expect((await outcome(again))?.finished_at).toBeGreaterThan(0);
    expect(await storeOf(ann.id)).toBe("own");
    expect(
      Object.keys(await everythingOf(ann.id, env.TRIAL)).filter((table) => inStore(table)),
    ).toEqual([]);
    expect(await storeOf(ben.id)).toBe("shared");
    await empty(env.TRIAL);
  });

  it("is found again after the database went back to a moment before it moved", async () => {
    const ann = await aMember("Ann");
    const ben = await aMember("Ben");
    const cat = await aMember("Cat");
    // Cat's move is under way, and her store holds no library yet.
    await db.batch([
      db
        .prepare("INSERT INTO store_moves (user_id, state, asked_at) VALUES (?, 'copying', 1)")
        .bind(cat.id),
      db.prepare("UPDATE users SET store = 'moving' WHERE id = ?").bind(cat.id),
    ]);
    const benBefore = await everythingOf(ben.id);
    await move(ann);
    const inHerStore = await everythingOf(ann.id, stores);
    // Dan joined after the moment, and last night's backup has him.
    const dan = await aMember("Dan");
    const last = await backup();
    await forget(dan);
    // The database went back: her library is said to be in it, and a row of it is there again.
    await db.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(ann.id).run();
    await insert("items", {
      id: id(),
      user_id: ann.id,
      url: "https://example.test/old",
      status: "ready",
      created_at: 1,
      updated_at: 1,
    });
    const flagOf = (member: string) =>
      db.prepare("SELECT store FROM users WHERE id = ?").bind(member).first("store");
    const moveOf = (member: string) =>
      db
        .prepare(
          "SELECT state, turned_at, touched_at, ended_at, reason FROM store_moves WHERE user_id = ?",
        )
        .bind(member)
        .first<Record<string, unknown>>();
    useStores(
      () => stores,
      (member) => member === ann.id,
    );

    const instance = id();
    const answered = await restore(env, twice, instance, { kind: "register" });
    // She is set right, and her move is where the turn leaves one: the mover takes the old rows.
    expect(await flagOf(ann.id)).toBe("own");
    expect(await moveOf(ann.id)).toEqual({
      state: "leaving",
      turned_at: expect.any(Number),
      touched_at: 0,
      ended_at: null,
      reason: null,
    });
    expect(await everythingOf(ann.id, stores)).toEqual(inHerStore);
    // Nothing is changed for an account whose store holds nothing.
    expect(await flagOf(ben.id)).toBe("shared");
    expect(await moveOf(ben.id)).toBeNull();
    expect(await everythingOf(ben.id)).toEqual(benBefore);
    expect(await flagOf(cat.id)).toBe("moving");
    expect(await moveOf(cat.id)).toMatchObject({ state: "copying", ended_at: null });
    // Dan's id is for the portal, and not in what the public run prints.
    const row = await outcome(instance);
    expect(row).toMatchObject({ rows: answered.rows, files: 0 });
    expect(row?.error).toContain(dan.id);
    expect(JSON.stringify(answered)).not.toContain(dan.id);
    expect(answered.said).toContain("accounts of the backup that the database does not have");

    // The night after copies her store again.
    useStores(() => stores);
    const after = await backup();
    expect(await storeCopy(after.id, ann.id)).toBeDefined();
    expect(after.id > last.id).toBe(true);
    await db.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(cat.id).run();
  });

  it("leaves out what its member deleted for good since", async () => {
    const ann = await aMember("Ann");
    const at = Date.now();
    const gone = id();
    await insert("items", {
      id: gone,
      user_id: ann.id,
      url: "https://example.test/private",
      title: "Private",
      status: "ready",
      created_at: at,
      updated_at: at,
    });
    await move(ann);
    const manifest = await backup();
    await insert(
      "changes",
      {
        user_id: ann.id,
        entity: "item",
        entity_id: gone,
        op: "delete",
        fields: "{}",
        created_at: at,
      },
      stores,
    );
    await stores.prepare("DELETE FROM items WHERE id = ?").bind(gone).run();
    await stores.prepare("DELETE FROM snapshots WHERE user_id = ?").bind(ann.id).run();

    const asked = { kind: "member", member: ann.id, backup: manifest.id } as const;
    const done = await put(asked);
    expect(done).toMatchObject({ error: null });
    const now = await everythingOf(ann.id, stores);
    expect(now.snapshots).toHaveLength(1);
    expect(now.items).toHaveLength(1);
    expect(JSON.stringify(now.items)).not.toContain(gone);
    // Its ids are not kept with the keeper either.
    expect(
      await env.KEEPER.prepare("SELECT COUNT(*) AS n FROM gone WHERE restore_id LIKE ?")
        .bind(`${done?.id}%`)
        .first(),
    ).toEqual({ n: 0 });
  });

  it("is not a good night when a store could not be copied, and the others are still there", async () => {
    const ann = await aMember("Ann");
    const ben = await aMember("Ben");
    await move(ann);
    await move(ben);
    useStores((member) => {
      if (member === ben.id) throw new Error("SELECT title FROM items: the store is away");
      return stores;
    });
    const { row, manifest } = await night();
    expect(row?.finished_at).toBeGreaterThan(0);
    expect(row?.error).toBe("1 of 2 libraries in stores of their own could not be copied");
    expect(manifest.stores).toEqual({ copied: 1, failed: 1 });
    expect(await storeCopy(manifest.id, ann.id)).toBeDefined();
    expect(await storeCopy(manifest.id, ben.id)).toBeUndefined();

    // That day has nothing of Ben's library: a restore from it is refused, and with `replace`
    // it would have emptied his store.
    useStores(() => stores);
    const benBefore = await everythingOf(ben.id, stores);
    for (const replace of [false, true])
      expect(
        await refused({ kind: "member", member: ben.id, backup: manifest.id, replace }),
      ).toContain("copy of this member's store was not made");
    expect(await everythingOf(ben.id, stores)).toEqual(benBefore);
    expect(Object.keys(benBefore).length).toBeGreaterThan(2);

    // And a keeper that reaches no store says the same of every one.
    useStores(null);
    const none = await night();
    expect(none.row?.error).toBe("2 of 2 libraries in stores of their own could not be copied");
    const asked = { kind: "member", member: ann.id, backup: manifest.id } as const;
    expect(await refused(asked)).toContain("cannot reach");
  });

  it("ends a run that failed with words that name nobody and quote nothing", async () => {
    const ann = await aMember("Ann");
    await move(ann);
    const manifest = await backup();
    const copy = await storeCopy(manifest.id, ann.id);
    const chunk = copy?.chunks.items?.[0] as Chunk;
    const ends = async () => {
      const instance = id();
      const request = { kind: "member", member: ann.id, backup: manifest.id } as const;
      const said = await restore(env, atOnce, instance, request).then(
        () => "",
        (error: Error) => error.message,
      );
      // The run says what the keeper's own list says.
      expect((await outcome(instance))?.error).toBe(said);
      expect(said).not.toContain(ann.id);
      expect(said).not.toContain("secret");
      return said;
    };
    // No JSON, though the hash is right: written wrong, and not changed since.
    const lines = ["a secret word"];
    await spoil(chunk.key, lines);
    const key = storeManifestKey(manifest.id, ann.id);
    const wrong = {
      ...copy,
      chunks: { ...copy?.chunks, items: [{ ...chunk, hash: await hashOf(lines) }] },
    };
    await env.BACKUPS.put(key, JSON.stringify(wrong));
    expect(await ends()).toBe("a part of the backup could not be read");

    await env.BACKUPS.put(key, JSON.stringify(copy));
    expect(await ends()).toBe(
      `a part of the backup was changed: items of a store, up to row ${chunk.last}`,
    );
    await env.BACKUPS.delete(chunk.key);
    expect(await ends()).toBe(
      `a part of the backup is missing: items of a store, up to row ${chunk.last}`,
    );
  });

  it("is in the weekly test, a few stores at a time", async () => {
    const members = [];
    for (let n = 0; n <= STORES_TESTED; n++) {
      const member = await aMember(`Member ${n}`);
      await move(member);
      members.push(member);
    }
    const manifest = await backup();
    expect(manifest.stores).toEqual({ copied: members.length, failed: 0 });
    const ofDatabase = Object.values(manifest.chunks)
      .flat()
      .reduce((sum, chunk) => sum + chunk.rows, 0);
    const done = await put({ kind: "test", backup: manifest.id });
    expect(done).toMatchObject({ error: null, skipped: 0 });
    expect(done?.rows).toBeGreaterThan(ofDatabase);
    expect((await readSchema(env.TRIAL)).tables).toEqual([]);

    // Their files are looked for too: each of these libraries has one.
    expect(done?.files).toBeGreaterThanOrEqual(STORES_TESTED);

    // A part of every copy is changed: whichever stores have their turn, the test fails.
    for (const member of members) {
      const copy = await storeCopy(manifest.id, member.id);
      const chunk = copy?.chunks.items?.[0];
      await spoil(chunk?.key as string, ['["1","x"]']);
    }
    expect(await refused({ kind: "test", backup: manifest.id })).toMatch(/store/);
    expect((await readSchema(env.TRIAL)).tables).toEqual([]);
  });
});

describe("the whole database", () => {
  it("is refused while anybody is in it, and fills an empty one", async () => {
    const ann = await aMember("Ann");
    await aMember("Ben");
    const manifest = await backup();
    expect(await refused({ kind: "database", backup: manifest.id })).toContain("not empty");

    // A new database, as the API's migrations leave it: the trial database stands in for it.
    await empty(env.TRIAL);
    await env.TRIAL.batch(manifest.schema.sql.map((sql) => env.TRIAL.prepare(sql)));
    const elsewhere = { ...env, LIBRARY_DB: env.TRIAL };
    const instance = id();
    await restore(elsewhere, atOnce, instance, { kind: "database", backup: manifest.id });
    expect(await outcome(instance)).toMatchObject({ error: null, skipped: 0 });
    for (const table of ["users", "items", "invites", "credentials", "changes", "search_index"]) {
      const count = `SELECT COUNT(*) AS n FROM ${table}`;
      expect(await env.TRIAL.prepare(count).first(), table).toEqual(
        await db.prepare(count).first(),
      );
    }
    const keys = "SELECT group_concat(DISTINCT typeof(public_key)) AS kinds FROM credentials";
    expect(await env.TRIAL.prepare(keys).first()).toEqual({ kinds: "text" });
    const invite = "SELECT user_id FROM invites WHERE used_by = ?";
    expect(await env.TRIAL.prepare(invite).bind(ann.id).first()).toEqual({ user_id: ann.id });
    // The next change gets a number no device has seen.
    const seq = "SELECT seq FROM sqlite_sequence WHERE name = 'changes'";
    expect(await env.TRIAL.prepare(seq).first()).toEqual(await db.prepare(seq).first());
    await empty(env.TRIAL);
  });
});

describe("rows as text", () => {
  const columns = [
    { name: "id", blob: false, notNull: true },
    { name: "bytes", blob: true, notNull: false, kinds: true as const },
    { name: "real", blob: false, notNull: false },
    ...Array.from({ length: 40 }, (_, i) => ({ name: `c${i}`, blob: false, notNull: false })),
  ];
  const table: Table = { name: "wide", columns, refs: [] };
  const make = async () => {
    await env.TRIAL.prepare("DROP TABLE IF EXISTS wide").run();
    await env.TRIAL.prepare(
      `CREATE TABLE wide (id TEXT PRIMARY KEY, bytes BLOB, real REAL, ${Array.from({ length: 40 }, (_, i) => `c${i}`).join(", ")})`,
    ).run();
  };

  it("come back as they were: wide, large, empty, bytes and numbers", async () => {
    await make();
    const large = 'é\n"\\'.repeat(300_000);
    await insert(
      "wide",
      { id: "a", bytes: PICTURE, real: 0.1, c0: 9007199254740991, c39: "]" },
      env.TRIAL,
    );
    await insert(
      "wide",
      { id: "b", bytes: new Uint8Array(), real: 1e300, c1: "", c30: null },
      env.TRIAL,
    );
    await insert("wide", { id: "c", bytes: PICTURE, real: 2, c2: large }, env.TRIAL);
    // A bytes column holds what was put there: a text stays a text, as a passkey's key is, and so
    // does one that looks like a backup's own mark, and a number (which D1 binds as a real).
    await insert("wide", { id: "d", bytes: "pQECAyYgASFYIA", c3: "x" }, env.TRIAL);
    await insert("wide", { id: "e", bytes: "blob:00ff", c2: large }, env.TRIAL);
    await insert("wide", { id: "f", bytes: 7 }, env.TRIAL);
    const all = async () =>
      (await env.TRIAL.prepare("SELECT rowid, * FROM wide ORDER BY id").raw()).map((r) =>
        JSON.stringify(r),
      );
    const before = await all();
    const rows = await nextRows(env.TRIAL, table, 0);
    expect(rows?.lines).toHaveLength(6);
    expect(
      rows?.lines.every((l) => (JSON.parse(l) as unknown[]).length === columns.length + 1),
    ).toBe(true);
    await make();
    const done = await writeRows(env.TRIAL, table, table, rows?.lines ?? [], {
      existing: "keep",
      numbered: true,
    });
    expect(done).toEqual({ written: 6, skipped: 0 });
    expect(await all()).toEqual(before);
    const kinds =
      "SELECT group_concat(typeof(bytes)) AS kinds FROM (SELECT bytes FROM wide ORDER BY id)";
    expect(await env.TRIAL.prepare(kinds).first()).toEqual({
      kinds: "blob,blob,blob,text,text,real",
    });
    expect(await nextRows(env.TRIAL, table, rows?.last ?? 0)).toBeNull();
    await env.TRIAL.prepare("DROP TABLE wide").run();
  });

  it("reads a backup from before values said what they were: a passkey's key as the text it was", async () => {
    // "pQEC" as such a backup has it: the hexadecimal of its letters.
    const hex = "70514543";
    const of = (name: string): Table => ({
      name,
      columns: [
        { name: "id", blob: false, notNull: true },
        { name: "public_key", blob: true, notNull: false },
      ],
      refs: [],
    });
    for (const [name, kind, large] of [
      ["credentials", "text", false],
      ["credentials", "text", true],
      ["other_keys", "blob", false],
    ] as const) {
      await env.TRIAL.prepare(`DROP TABLE IF EXISTS ${name}`).run();
      await env.TRIAL.prepare(`CREATE TABLE ${name} (id TEXT PRIMARY KEY, public_key BLOB)`).run();
      // A line too large for a statement of many goes in by itself, another way.
      const key = large ? hex.repeat(250_000) : hex;
      const done = await writeRows(env.TRIAL, of(name), of(name), [JSON.stringify([1, "a", key])], {
        existing: "replace",
        numbered: true,
      });
      expect(done).toEqual({ written: 1, skipped: 0 });
      const row = await env.TRIAL.prepare(
        `SELECT typeof(public_key) AS kind, length(public_key) AS length, substr(public_key, 1, 4) AS begins FROM ${name}`,
      ).first<{ kind: string; length: number; begins: unknown }>();
      expect([name, row?.kind, row?.length]).toEqual([name, kind, key.length / 2]);
      if (kind === "text") expect(row?.begins).toBe("pQEC");
      // And it is compared as that backup wrote it: the same line again, whatever kind it holds.
      const again = await nextRows(env.TRIAL, of(name), 0);
      expect(again?.lines).toEqual([JSON.stringify([1, "a", key.toUpperCase()])]);
      await env.TRIAL.prepare(`DROP TABLE ${name}`).run();
    }
  });

  it("go into a table that gained and lost columns since", async () => {
    await make();
    await insert("wide", { id: "a", real: 1, c0: "kept", c1: "lost" }, env.TRIAL);
    const rows = await nextRows(env.TRIAL, table, 0);
    await env.TRIAL.prepare("DROP TABLE wide").run();
    await env.TRIAL.prepare("CREATE TABLE wide (added TEXT DEFAULT 'new', c0, id TEXT)").run();
    const to: Table = {
      name: "wide",
      refs: [],
      columns: ["added", "c0", "id"].map((name) => ({ name, blob: false, notNull: false })),
    };
    await writeRows(env.TRIAL, table, to, rows?.lines ?? [], { existing: "keep", numbered: true });
    expect(await env.TRIAL.prepare("SELECT * FROM wide").first()).toEqual({
      added: "new",
      c0: "kept",
      id: "a",
    });
    await env.TRIAL.prepare("DROP TABLE wide").run();
  });

  it("says nothing of the text a broken part held", () => {
    let error: unknown;
    try {
      JSON.parse("a secret word");
    } catch (thrown) {
      error = thrown;
    }
    expect(failure(error)).not.toContain("secret");
    // As a step hands it on: a plain error with the same words.
    expect(failure(new Error((error as Error).message))).not.toContain("secret");
    expect(failure(new Error(`no answer in "store ${id()} 2"`))).toBe(
      'no answer in "store (an id) 2"',
    );
  });
});

describe("the order of tables", () => {
  const table = (name: string, refs: [string, string, boolean?][]): Table => ({
    name,
    columns: refs.map(([column, , notNull]) => ({ name: column, blob: false, notNull: !!notNull })),
    refs: refs.map(([column, to]) => ({ column, table: to })),
  });

  it("cuts a circle where a column may be empty", () => {
    const { tables, later } = inOrder([
      table("a", [["b_id", "b", true]]),
      table("b", [["a_id", "a"]]),
      table("c", [["a_id", "a", true]]),
    ]);
    expect(tables.map((t) => t.name)).toEqual(["b", "a", "c"]);
    expect(later).toEqual([{ table: "b", column: "a_id" }]);
  });

  it("has only that one in the library", async () => {
    expect((await readSchema(db)).later).toEqual([{ table: "invites", column: "user_id" }]);
  });
});
