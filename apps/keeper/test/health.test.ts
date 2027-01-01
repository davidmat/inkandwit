import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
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
      "SELECT worker, place, kind, frame, count FROM faults ORDER BY worker",
    ).all();
    expect(results).toEqual([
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

  it("counts the errors of the last hour, not those before it", async () => {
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
