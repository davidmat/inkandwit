import { env } from "cloudflare:test";
import { JOB_NAMES } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  countFaults,
  FAULT_DAYS,
  faultsIn,
  forgetFaults,
  frameOf,
  routeOf,
  WEB_ROWS,
} from "../src/faults";
import { health, troubles } from "../src/health";
import worker from "../src/index";
import { useStores } from "../src/stores";

const HOUR = 3600_000;
const now = Date.now();

const run = (over: Record<string, unknown>) =>
  ({
    scriptName: "library-api-production",
    eventTimestamp: now,
    event: null,
    logs: [],
    exceptions: [],
    outcome: "ok",
    scriptVersion: { id: "0123456789abcdef" },
    ...over,
  }) as unknown as TraceItem;
const request = (method: string, url: string, status = 200) => ({
  request: { method, url, headers: { cookie: "__Host-session=secret-cookie" } },
  response: { status },
});
const SECRET = "Private diary of Ann ann@example.test";
const error = (name = "TypeError", message = SECRET) => ({
  timestamp: now,
  name,
  message,
  stack: `${name}: ${message}\n    at Library.getItem (index.js:120:15)\n    at async fetch (index.js:9:1)`,
});

beforeEach(async () => {
  await env.KEEPER.batch(
    ["faults", "backups", "restores"].map((t) => env.KEEPER.prepare(`DELETE FROM ${t}`)),
  );
  await env.LIBRARY_DB.prepare("DELETE FROM dead_letters").run();
  await env.LIBRARY_DB.prepare("DELETE FROM job_runs").run();
});

describe("counting errors", () => {
  it("keeps where, what kind and when, and no word of it", async () => {
    const url = "https://api.inkandwit.app/items/01HZXABCDEF/content?q=diary";
    const items = [
      run({ event: request("GET", url), exceptions: [error()], outcome: "exception" }),
      run({ event: request("GET", url), exceptions: [error()], outcome: "exception" }),
      // Caught by the Worker, which answered 500.
      run({
        event: request("POST", "https://api.inkandwit.app/items", 500),
        logs: [{ level: "error", message: [SECRET], errorInfo: [error("RangeError")] }],
      }),
      run({ event: { queue: "library-production-ingest", batchSize: 3 }, outcome: "exceededCpu" }),
      run({ event: { cron: "*/15 * * * *", scheduledTime: now }, outcome: "exceededMemory" }),
      run({ event: { rpcMethod: "save" }, exceptions: [error("Ann's own", SECRET)] }),
    ];
    await countFaults(env.KEEPER, faultsIn(items, now));
    const { results } = await env.KEEPER.prepare(
      "SELECT worker, place, kind, frame, count, release FROM faults ORDER BY place",
    ).all();
    const from = "Library.getItem (index.js:120)";
    const api = { worker: "api", release: "01234567", count: 1 };
    expect(results).toEqual([
      { ...api, place: "GET /items/:value/content", kind: "TypeError", frame: from, count: 2 },
      { ...api, place: "POST /items", kind: "RangeError", frame: from },
      { ...api, place: "cron", kind: "exceededMemory", frame: "" },
      { ...api, place: "queue", kind: "exceededCpu", frame: "" },
      { ...api, place: "rpc save", kind: "Error", frame: from },
    ]);
    const all = JSON.stringify((await env.KEEPER.prepare("SELECT * FROM faults").all()).results);
    for (const word of ["diary", "Ann", "ann@", "secret", "01HZX"]) expect(all).not.toContain(word);
  });

  it("counts what the API tells it: a save that failed through our fault, and the web app's errors", async () => {
    const said = (...events: unknown[]) =>
      run({
        event: { queue: "library-production-ingest", batchSize: 1 },
        logs: events.map((event) => ({ level: "error", message: [event], errorInfo: [] })),
      });
    const seen = { kind: "TypeError", place: "/items/$itemId", frame: "index-Ab_1.js:1:7" };
    const items = [
      said(
        { message: SECRET, "event.name": "stage.failed", stage: "snapshot" },
        { message: SECRET, "event.name": "search.meaning", kind: "failed" },
        { message: SECRET, "event.name": "search.meaning", kind: SECRET },
        { message: SECRET, "event.name": "web.error", ...seen },
        // None of these is a name of the program's.
        { "event.name": "stage.failed", stage: "diary" },
        { "event.name": "web.error", ...seen, place: "/items/my diary" },
        { "event.name": "web.error", ...seen, kind: SECRET },
        { "event.name": "diary" },
        SECRET,
        null,
      ),
      // Only the API says these things.
      { ...said({ "event.name": "stage.failed", stage: "extract" }), scriptName: "library-mcp" },
    ] as TraceItem[];
    expect(await troubles(env, now)).toEqual([]);
    await countFaults(env.KEEPER, faultsIn(items, now));
    const { results } = await env.KEEPER.prepare(
      "SELECT worker, place, kind, frame, count FROM faults ORDER BY worker, place",
    ).all();
    expect(results).toEqual([
      { worker: "api", place: "search by meaning", kind: "failed", frame: "", count: 1 },
      { worker: "api", place: "stage snapshot", kind: "failed", frame: "", count: 1 },
      { worker: "web", ...seen, count: 1 },
    ]);
    // One such save is enough for an alert, for a day.
    expect(await troubles(env, now)).toEqual([{ what: "saves" }]);
    expect(await troubles(env, now + 25 * HOUR)).toEqual([]);
  });

  it("counts the runs of an agent role that failed, and tells of five in a day (decision 1810)", async () => {
    const said = (...events: unknown[]) =>
      run({ logs: events.map((e) => ({ level: "error", message: [e], errorInfo: [] })) });
    const failed = (kind: string, reason = "model_error") => ({
      message: SECRET,
      "event.name": "run.failed",
      run: kind,
      reason,
    });
    const four = said(
      failed("chat"),
      failed("chat"),
      failed("chat"),
      failed("compile", "no_model"),
    );
    await countFaults(
      env.KEEPER,
      faultsIn([four, said(failed("diary"), failed("chat", SECRET))], now),
    );
    const { results } = await env.KEEPER.prepare(
      "SELECT worker, place, kind, count FROM faults ORDER BY place",
    ).all();
    expect(results).toEqual([
      { worker: "api", place: "run chat", kind: "model_error", count: 3 },
      { worker: "api", place: "run compile", kind: "no_model", count: 1 },
    ]);
    expect(await troubles(env, now)).toEqual([]);
    await countFaults(env.KEEPER, faultsIn([said(failed("pitches"))], now));
    expect(await troubles(env, now)).toEqual([{ what: "runs" }]);
    expect(await troubles(env, now + 25 * HOUR)).toEqual([]);
  });

  it("tells of a made feed that has failed for a week, by the last run that counted", async () => {
    const ran = (at: number, failing: number) =>
      env.LIBRARY_DB.prepare(
        `INSERT INTO job_runs (id, job, trigger, status, result, queued_at, started_at)
         VALUES (?, 'made-feeds', 'cron', 'ok', ?, ?, ?)`,
      )
        .bind(`feeds-${at}`, JSON.stringify({ failing }), at, at)
        .run();
    await ran(now - 2000, 2);
    expect(await troubles(env, now)).toEqual([{ what: "made-feeds" }]);
    await ran(now - 1000, 0);
    expect(await troubles(env, now)).toEqual([]);
  });

  it("counts a member's store that fails, and alerts when it goes on or the store gave up (#837)", async () => {
    const MINUTE = HOUR / 60;
    const look = (at: number, event: object) =>
      run({
        eventTimestamp: at,
        event: { scheduledTime: new Date(at) },
        logs: [{ level: "error", message: [event], errorInfo: [] }],
      } as unknown as Partial<TraceItem>);
    const failed = (at: number, part: string) =>
      look(at, { message: SECRET, "event.name": "store.failed", part });
    const count = (...items: TraceItem[]) => countFaults(env.KEEPER, faultsIn(items, now));
    // Many stores at one moment, which all went well at the next look. A part is a name of ours.
    await count(
      ...Array.from({ length: 40 }, () => failed(now - 90 * MINUTE, "schedule")),
      failed(now - 90 * MINUTE, SECRET),
    );
    const { results } = await env.KEEPER.prepare(
      "SELECT worker, place, kind, count FROM faults",
    ).all();
    expect(results).toEqual([
      { worker: "api", place: "store schedule", kind: "failed", count: 40 },
    ]);
    expect(await troubles(env, now)).toEqual([]);
    await count(failed(now - 60 * MINUTE, "schedule"), failed(now - 30 * MINUTE, "retention"));
    expect(await troubles(env, now)).toEqual([{ what: "stores" }]);
    expect(await troubles(env, now + 22 * HOUR)).toEqual([{ what: "stores" }]);
    expect(await troubles(env, now + 25 * HOUR)).toEqual([]);

    await env.KEEPER.prepare("DELETE FROM faults").run();
    await count(look(now, { "event.name": "store.asleep" }));
    expect(await troubles(env, now)).toEqual([{ what: "stores" }]);
  });

  it("counts what went wrong in the iPhone app with its version, and alerts nobody for it", async () => {
    const fault = { kind: "crash", place: "app", frame: "InkAndWit+0x1a2b", version: "1.0" };
    const line = (event: object) => ({ level: "error", message: [event], errorInfo: [] });
    const said = run({
      event: { request: { method: "POST", url: "https://api.inkandwit.app/app-faults" } },
      logs: [
        { "event.name": "app.error", message: SECRET, ...fault, build: "12" },
        { "event.name": "app.error", ...fault, build: "12" },
        { "event.name": "app.error", ...fault, build: "13" },
        { "event.name": "app.error", ...fault, build: "12", place: "my diary" },
        { "event.name": "app.error", ...fault, build: "12", kind: SECRET },
      ].map(line),
    });
    await countFaults(env.KEEPER, faultsIn([said], now));
    const { results } = await env.KEEPER.prepare(
      "SELECT worker, place, kind, frame, count FROM faults ORDER BY frame",
    ).all();
    const row = { worker: "iphone", place: "app", kind: "crash" };
    expect(results).toEqual([
      { ...row, frame: "1.0 (12) InkAndWit+0x1a2b", count: 2 },
      { ...row, frame: "1.0 (13) InkAndWit+0x1a2b", count: 1 },
    ]);
    expect(await troubles(env, now)).toEqual([]);
  });

  it("keeps a few rows of the web app's errors at most, however many differ", async () => {
    const at = Math.floor(now / 600_000) * 600_000;
    const many = (from: number) =>
      Array.from({ length: 30 }, (_, n) => ({
        worker: "web",
        place: "/",
        kind: "TypeError",
        frame: `a.js:1:${from + n}`,
        at,
        release: "",
      }));
    await countFaults(env.KEEPER, many(1));
    await countFaults(env.KEEPER, many(100));
    const rows = await env.KEEPER.prepare(
      "SELECT COUNT(*) AS n, SUM(count) AS all_of_them FROM faults",
    ).first();
    expect(rows).toEqual({ n: WEB_ROWS + 1, all_of_them: 60 });
  });

  it("counts nothing that is no fault", () => {
    const fine = [
      run({ event: request("GET", "https://api.inkandwit.app/items", 404) }),
      run({ outcome: "canceled" }),
      run({ outcome: "responseStreamDisconnected" }),
      run({ scriptName: "somebody-elses", exceptions: [error()] }),
    ];
    expect(faultsIn(fine, now)).toEqual([]);
  });

  it("takes no line of a message for a line of the stack", () => {
    const message = "oops\n    at Ann.diary (secret.js:1:2)";
    const stack = `Error: ${message}\n    at ok (index.js:3:4)`;
    expect(frameOf(message, stack)).toBe("ok (index.js:3)");
    // With another message in it than the one that is known, nothing is told apart.
    expect(frameOf("shortened", stack)).toBe("");
    expect(routeOf("no address")).toBe("/:value");
  });

  it("keeps no word of an address that is not a route's", () => {
    expect(routeOf("https://a.test/items/my-private-diary")).toBe("/items/:value");
    expect(routeOf("https://a.test/shared/my-private-diary?q=ann")).toBe("/:value/:value");
  });

  it("adds to the ten minutes, and forgets after a month", async () => {
    const fault = {
      worker: "mcp",
      place: "queue",
      kind: "Error",
      frame: "",
      release: "a",
      at: now,
    };
    await countFaults(env.KEEPER, [fault]);
    await countFaults(env.KEEPER, [fault, { ...fault, at: now - FAULT_DAYS * 25 * HOUR }]);
    await forgetFaults(env.KEEPER, now);
    const { results } = await env.KEEPER.prepare("SELECT count FROM faults").all();
    expect(results).toEqual([{ count: 2 }]);
  });
});

describe("whether all is well", () => {
  const job = (name: string, status: string, ago: number) =>
    env.LIBRARY_DB.prepare(
      "INSERT INTO job_runs (id, job, trigger, status, queued_at, started_at) VALUES (?, ?, 'cron', ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), name, status, now - ago, now - ago)
      .run();
  const backup = (ago: number, failed: string | null = null) =>
    env.KEEPER.prepare(
      "INSERT INTO backups (id, started_at, finished_at, error) VALUES (?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), now - ago, now - ago, failed)
      .run();
  const tested = (ago: number, failed: string | null = null) =>
    env.KEEPER.prepare(
      "INSERT INTO restores (id, kind, started_at, finished_at, error) VALUES (?, 'test', ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), now - ago, now - ago, failed)
      .run();

  it("says nothing on a good day, and nothing yet on the first", async () => {
    expect(await troubles(env, now)).toEqual([]);
    await job("push", "ok", 60_000);
    await backup(20 * HOUR);
    await tested(24 * HOUR);
    expect(await troubles(env, now)).toEqual([]);
  });

  it("names each thing that is wrong", async () => {
    for (const ago of [HOUR, 2 * HOUR, 3 * HOUR]) {
      await job("retention", "failed", ago);
      // One good run among them is enough.
      await job("push", ago === 2 * HOUR ? "ok" : "failed", ago);
    }
    await backup(40 * HOUR);
    await backup(HOUR, "it failed");
    await tested(10 * 24 * HOUR);
    // One message is tried again by itself, one is a run the admin asked for, one waits.
    const letter = env.LIBRARY_DB.prepare(
      "INSERT INTO dead_letters (id, kind, message, again_at, created_at) VALUES (?, ?, '{}', ?, ?)",
    );
    await letter.bind("later", "index", now + HOUR, now).run();
    await letter.bind("pressed", "job", null, now).run();
    expect((await troubles(env, now)).map((t) => t.what)).not.toContain("letters");
    await letter.bind("waits", "index", null, now).run();
    await countFaults(
      env.KEEPER,
      Array.from({ length: 25 }, () => ({
        worker: "api",
        place: "queue",
        kind: "Error",
        frame: "",
        release: "",
        at: now,
      })),
    );
    expect(await troubles(env, now)).toEqual([
      { what: "schedule" },
      { what: "step", step: "retention" },
      { what: "letters" },
      { what: "backup" },
      { what: "restore-test" },
      { what: "errors" },
    ]);
  });

  const MINUTE = 60_000;
  const TICK = 15 * MINUTE;

  it("names a step that never ends, as one that fails (#836)", async () => {
    // Four ticks; the newest may still be at work.
    for (let tick = 0; tick < 4; tick++)
      for (const [n, name] of JOB_NAMES.entries()) {
        const ago = tick * TICK + 5 * MINUTE - n;
        if (n < 2) await job(name, "ok", ago);
        if (n === 2) await job(name, "running", ago);
      }
    const first = await troubles(env, now);
    expect(first.filter((t) => t.what === "step")).toEqual([]);
    // Once the third of them is lost, the step has failed three times.
    await job("librarian", "running", 4 * TICK);
    expect(await troubles(env, now)).toEqual([{ what: "step", step: "librarian" }]);
  });

  it("names the steps that are never reached, and none that was slow once", async () => {
    await job("retention", "ok", 26 * HOUR);
    // Slow once: one tick without it, and a good run since.
    await job("push", "ok", 24 * HOUR);
    await job("push", "running", 90 * MINUTE);
    await job("push", "ok", 5 * MINUTE);
    // New: it has no run yet, and may come with the next tick.
    for (let ago = 25 * HOUR; ago > 0; ago -= TICK) await job("stalled", "ok", ago);
    expect(await troubles(env, now)).toEqual([{ what: "step", step: "retention" }]);
  });

  it("names no step for the time in which the whole schedule stood still", async () => {
    await job("stalled", "ok", 10 * HOUR);
    await job("retention", "ok", 10 * HOUR);
    for (const ago of [40, 25, 10]) await job("stalled", "ok", ago * MINUTE);
    expect(await troubles(env, now)).toEqual([]);
  });

  it("names files that were lost until everybody's were put back", async () => {
    await env.KEEPER.prepare(
      "INSERT INTO backups (id, started_at, finished_at, files_gone, files_lost) VALUES ('lost', ?, ?, 9, 2)",
    )
      .bind(now - 3 * HOUR, now - 3 * HOUR)
      .run();
    await backup(HOUR);
    expect(await troubles(env, now)).toEqual([{ what: "files" }]);
    expect((await health(env, now)).backups[1]).toMatchObject({ filesGone: 9, filesLost: 2 });
    const restored = (member: string | null, ago: number) =>
      env.KEEPER.prepare(
        "INSERT INTO restores (id, kind, member, started_at, finished_at) VALUES (?, 'files', ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), member, now - ago, now - ago)
        .run();
    // One member's are not everybody's, and a restore of before found none of these.
    await restored("somebody", HOUR);
    await restored(null, 4 * HOUR);
    expect(await troubles(env, now)).toEqual([{ what: "files" }]);
    await restored(null, 2 * HOUR);
    expect(await troubles(env, now)).toEqual([]);
  });

  it("still names a burst of errors hours later, and not a few spread over the day (#838)", async () => {
    const fault = { worker: "api", place: "queue", kind: "Error", frame: "", release: "a" };
    const many = (n: number, ago: number) =>
      countFaults(
        env.KEEPER,
        Array.from({ length: n }, () => ({ ...fault, at: now - ago })),
      );
    await many(30, 25 * HOUR);
    for (let hour = 1; hour <= 24; hour++) await many(1, hour * HOUR - 30 * MINUTE);
    expect(await troubles(env, now)).toEqual([]);
    await many(30, 5 * HOUR);
    expect(await troubles(env, now)).toEqual([{ what: "errors" }]);
  });

  it("counts an hour's errors together, not those of two", async () => {
    await backup(HOUR);
    await tested(HOUR);
    const at = Date.UTC(2026, 11, 22, 11, 30);
    const fault = { worker: "api", place: "queue", kind: "Error", frame: "", release: "a" };
    const early = Array.from({ length: 24 }, () => ({ ...fault, at: at - 1.4 * HOUR }));
    await countFaults(env.KEEPER, [...early, { ...fault, at: at - HOUR / 2 }]);
    expect(await troubles(env, at)).not.toContainEqual({ what: "errors" });
    // Nor what a browser said, however often, or a save, which has an alert of its own.
    const said = Array.from({ length: 30 }, () => ({ ...fault, at: at - HOUR / 3 }));
    await countFaults(env.KEEPER, [
      ...said.map((one) => ({ ...one, worker: "web", place: "/" })),
      ...said.map((one) => ({ ...one, place: "stage extract" })),
    ]);
    expect(await troubles(env, at)).not.toContainEqual({ what: "errors" });
    await countFaults(
      env.KEEPER,
      early.map(() => ({ ...fault, at: at - HOUR / 3 })),
    );
    expect(await troubles(env, at)).toContainEqual({ what: "errors" });
  });

  it("notices when no backup was ever made", async () => {
    const later = await troubles(env, now + 10 * 24 * HOUR);
    expect(later).toEqual([{ what: "backup" }, { what: "restore-test" }]);
  });

  describe("what waits for the admin (#761)", () => {
    const DAY = 24 * HOUR;
    const member = crypto.randomUUID();
    const db = env.LIBRARY_DB;
    const clear = async () => {
      useStores(null);
      for (const where of [db, env.STORES]) {
        for (const table of ["reports", "report_marks", "data_requests", "items"])
          await where.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(member).run();
        await where.prepare("DELETE FROM users WHERE id = ?").bind(member).run();
        await where.prepare("DELETE FROM invites WHERE id = ?").bind(member).run();
      }
      await db.prepare("DELETE FROM invite_requests").run();
    };
    beforeEach(async () => {
      await clear();
      for (const where of [db, env.STORES])
        await where.batch([
          where
            .prepare(
              "INSERT INTO invites (id, token_hash, created_at, expires_at) VALUES (?1, ?1, 0, 0)",
            )
            .bind(member),
          where
            .prepare(
              "INSERT INTO users (id, name, invite_id, created_at, updated_at) VALUES (?1, 'Ann', ?1, 0, 0)",
            )
            .bind(member),
        ]);
    });
    afterEach(clear);
    const share = async (where: D1Database, ago: number) => {
      const at = now - ago;
      await where.batch([
        where
          .prepare(
            `INSERT INTO items (id, user_id, url, status, created_at, updated_at)
             VALUES ('shared', ?, 'https://example.test/', 'ready', 0, 0)`,
          )
          .bind(member),
        where
          .prepare(
            `INSERT INTO reports (id, user_id, item_id, note, activity_id, created_at, updated_at, expires_at)
             VALUES ('share', ?, 'shared', 'Private words', 'a', ?2, ?2, ?3)`,
          )
          .bind(member, at, at + 30 * DAY),
      ]);
    };

    it("is a request about personal data from a week before its day, until it is answered", async () => {
      const ask = db.prepare(
        `INSERT INTO data_requests (id, user_id, kind, words, created_at, due_at)
         VALUES ('asked', ?, 'access', 'Private words', 0, ?)`,
      );
      await ask.bind(member, now + 8 * DAY).run();
      expect(await troubles(env, now)).toEqual([]);
      expect(await troubles(env, now + DAY)).toEqual([{ what: "data-request" }]);
      // And past it.
      expect(await troubles(env, now + 9 * DAY)).toContainEqual({ what: "data-request" });
      await db.prepare("UPDATE data_requests SET answered_at = 1, answer = 'x'").run();
      expect(await troubles(env, now + DAY)).toEqual([]);
    });

    it("is a request for an invitation after a week", async () => {
      await db
        .prepare("INSERT INTO invite_requests (id, email, created_at) VALUES ('r', 'a@b.test', ?)")
        .bind(now - 6 * DAY)
        .run();
      expect(await troubles(env, now)).toEqual([]);
      expect(await troubles(env, now + DAY)).toEqual([{ what: "invite-request" }]);
    });

    it("is a shared page that nobody opened for three days, while the portal shows it", async () => {
      await share(db, 2 * DAY);
      expect(await troubles(env, now)).toEqual([]);
      const later = now + DAY;
      expect(await troubles(env, later)).toEqual([{ what: "shared-page" }]);
      await db.prepare("UPDATE items SET deleted_at = 1 WHERE id = 'shared'").run();
      expect(await troubles(env, later)).toEqual([]);
      await db.prepare("UPDATE items SET deleted_at = NULL WHERE id = 'shared'").run();
      await db.prepare("UPDATE reports SET opened_at = 1 WHERE id = 'share'").run();
      expect(await troubles(env, later)).toEqual([]);
    });

    it("is one of a library in a store of its own too, and a store that is away is no trouble", async () => {
      await share(env.STORES, 4 * DAY);
      await db.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(member).run();
      await db
        .prepare("INSERT INTO report_marks (id, user_id, expires_at) VALUES ('share', ?, ?)")
        .bind(member, now + 26 * DAY)
        .run();
      useStores(() => env.STORES);
      // Any number that were opened, and are marked until they run out, stand in front of it.
      await db.batch(
        Array.from({ length: 60 }, (_, i) => [
          db
            .prepare("INSERT INTO report_marks (id, user_id, expires_at) VALUES (?, ?, ?)")
            .bind(`opened-${i}`, member, now + 20 * DAY),
          db
            .prepare(
              `INSERT INTO admin_audit (id, admin_id, admin_name, via, action, subject, created_at)
               VALUES (?1, 'admin', 'Owner', 'portal', 'report.read', ?1, 0)`,
            )
            .bind(`opened-${i}`),
        ]).flat(),
      );
      expect(await troubles(env, now)).toEqual([{ what: "shared-page" }]);
      await env.STORES.prepare("UPDATE reports SET opened_at = 1 WHERE id = 'share'").run();
      expect(await troubles(env, now)).toEqual([]);
      useStores(() => {
        throw new Error("the store is away");
      });
      expect(await troubles(env, now)).toEqual([]);
    });
  });

  it("says so when the library's database does not answer", async () => {
    const LIBRARY_DB = {
      prepare() {
        throw new Error("no such database");
      },
    } as unknown as D1Database;
    expect(await troubles({ ...env, LIBRARY_DB }, now)).toEqual([{ what: "database" }]);
  });

  it("gives the portal the figures", async () => {
    await backup(HOUR);
    await tested(HOUR, "a part of the backup is missing");
    await countFaults(env.KEEPER, faultsIn([run({ outcome: "exceededCpu" })], now));
    const page = await health(env, now);
    expect(page.backups).toHaveLength(1);
    expect(page.restores[0]).toMatchObject({
      kind: "test",
      error: expect.stringContaining("part"),
    });
    expect(page.faults[0]).toMatchObject({ worker: "api", place: "start", count: 1, today: 1 });
  });
});

describe("the keeper's address", () => {
  const get = (path: string, init?: RequestInit) =>
    worker.fetch(
      new Request(`https://keeper.inkandwit.app${path}`, init) as Parameters<
        typeof worker.fetch
      >[0],
      env,
    );

  it("says its version, and in fixed words whether all is well", async () => {
    expect(await (await get("/health")).json()).toMatchObject({ service: "keeper" });
    expect(await (await get("/status")).json()).toEqual({ troubles: [] });
    for (const [path, init] of [
      ["/", undefined],
      ["/backups", undefined],
      ["/status", { method: "POST" }],
    ] as const) {
      const answer = await get(path, init);
      expect(answer.status).toBe(404);
      expect(answer.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    }
  });
});
