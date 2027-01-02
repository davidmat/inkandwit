/**
 * The bench Worker, offline: sign-in and sessions against a stand-in BenchService, runs driven
 * step by step against a stand-in model, the budget holds, stop, retries and "make default".
 */
import { env } from "cloudflare:test";
import type { Runner, WorkloadSetting } from "@library/ai";
import type { BenchApi, BenchSource } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { RECHECK_MS, sessionCookie, sha256Hex, stateCookie } from "../src/auth";
import type { Dataset } from "../src/cases";
import { benchConfig } from "../src/config";
import { app } from "../src/index";
import { benchMedia } from "../src/media";
import type { Plan } from "../src/plan";
import { type RunContext, runBench, runCase, type Steps } from "../src/run";
import { RunRequestInput } from "../src/start";
import { createRun, finishRun, getRun, requestStop, summaries } from "../src/store";
import { BASE, chat } from "./node/fixtures";

const ORIGIN = env.BENCH_ORIGIN;

class Library implements BenchApi {
  admins = new Set(["owner"]);
  ended = new Set<string>();
  tickets = new Map<string, { state: string; userId: string }>();
  defaults: { userId: string; workload: string; setting: unknown; source: BenchSource }[] = [];
  async signIn(ticket: string, state: string) {
    const t = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return t && t.state === state && this.admins.has(t.userId)
      ? { userId: t.userId, name: "Owner", opening: `opening-of-${ticket}` }
      : null;
  }
  async isAdmin(userId: string, opening?: string) {
    return this.admins.has(userId) && !this.ended.has(opening ?? "");
  }
  async configuration() {
    return {
      config: BASE,
      catalogue: [
        {
          model: "@cf/test/other",
          label: "Other",
          provider: "Workers AI",
          kind: "chat" as const,
          price: { input: 1, output: 2 },
        },
      ],
    };
  }
  async makeDefault(userId: string, workload: string, setting: unknown, source: BenchSource) {
    this.defaults.push({ userId, workload, setting, source });
    return { ok: true as const };
  }
}

let library: Library;
let created: { id: string; params: unknown }[];
const testEnv = () =>
  ({
    ...env,
    LIBRARY: library,
    RUNS: {
      async create(options: { id: string; params: unknown }) {
        created.push(options);
        return { id: options.id };
      },
      async get() {
        throw new Error("no instance");
      },
    },
  }) as unknown as Env;

beforeEach(async () => {
  library = new Library();
  created = [];
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM results"),
    env.DB.prepare("DELETE FROM reservations"),
    env.DB.prepare("DELETE FROM spend"),
    env.DB.prepare("DELETE FROM runs"),
  ]);
});

const request = (path: string, init: RequestInit = {}) =>
  app.request(new URL(path, ORIGIN).href, { redirect: "manual", ...init }, testEnv());

/** Signs in through /sign-in and /auth and returns the session cookie. */
async function signIn(userId = "owner"): Promise<string> {
  const start = await request("/sign-in");
  expect(start.status).toBe(302);
  const to = new URL(start.headers.get("Location") ?? "");
  expect(to.origin + to.pathname).toBe(new URL("/bench-sign-in", env.API_ORIGIN).href);
  const state = to.searchParams.get("state") ?? "";
  expect(start.headers.get("Set-Cookie")).toContain(`${stateCookie(env)}=${state}`);
  library.tickets.set("ticket-1", { state, userId });
  const back = await request(`/auth?ticket=ticket-1&state=${state}`, {
    headers: { Cookie: `${stateCookie(env)}=${state}` },
  });
  expect(back.status).toBe(302);
  const cookie = /bench_session=([^;]+)/.exec(back.headers.get("Set-Cookie") ?? "")?.[1];
  if (!cookie) throw new Error("no session");
  return `${sessionCookie(env)}=${cookie}`;
}

const post = (
  path: string,
  cookie: string,
  form: Record<string, string | string[]>,
  origin: string = ORIGIN,
) => {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form))
    for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
  return request(path, {
    method: "POST",
    headers: {
      Cookie: cookie,
      Origin: new URL(origin).origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
};

describe("sign-in", () => {
  it("names its deployed session cookie __Host-, so a sibling host cannot set it (decision 577)", () => {
    expect(sessionCookie({ ...env, ENVIRONMENT: "production" })).toBe("__Host-bench_session");
    expect(sessionCookie({ ...env, ENVIRONMENT: "staging" })).toBe("__Host-bench_session");
    // And so is the sign-in's state cookie, at the path a __Host- cookie must have (#280).
    expect(stateCookie({ ...env, ENVIRONMENT: "production" })).toBe("__Host-bench_state");
  });

  it("sets the sign-in's state cookie for the whole site (#280)", async () => {
    const start = await request("/sign-in");
    expect(start.headers.get("Set-Cookie")).toMatch(/Path=\/(;|$)/);
  });

  it("answers /health without a session and sends everything else to sign in", async () => {
    expect((await request("/health")).status).toBe(200);
    // Every answer has the headers, a redirect and a refusal too (decision 1085).
    for (const path of ["/health", "/", "/signed-out", "/auth"]) {
      const { headers } = await request(path);
      expect(headers.get("Content-Security-Policy"), path).toContain("default-src 'none'");
      expect(headers.get("Content-Security-Policy"), path).toContain("frame-ancestors 'none'");
      expect(headers.get("X-Content-Type-Options"), path).toBe("nosniff");
      expect(headers.get("Strict-Transport-Security"), path).toBeTruthy();
    }
    const page = await request("/");
    expect(page.status).toBe(302);
    expect(page.headers.get("Location")).toBe("/sign-in");
  });

  it("refuses a ticket brought back to another browser (state not its own)", async () => {
    const start = await request("/sign-in");
    const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
    library.tickets.set("t", { state, userId: "owner" });
    const back = await request(`/auth?ticket=t&state=${state}`, {
      headers: { Cookie: `${stateCookie(env)}=other` },
    });
    expect(back.status).toBe(403);
  });

  it("signs the admin in, and refuses someone who is not the admin", async () => {
    const cookie = await signIn();
    const page = await request("/", { headers: { Cookie: cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<h1>Runs</h1>");
    await expect(signIn("member")).rejects.toThrow();
  });

  it("asks the API again after a minute, and ends the session of a former admin", async () => {
    const cookie = await signIn();
    await env.DB.prepare("UPDATE sessions SET checked_at = ?")
      .bind(Date.now() - RECHECK_MS - 1)
      .run();
    library.admins.clear();
    // To the sign-in, where the API says who may open the bench.
    const sent = await request("/", { headers: { Cookie: cookie } });
    expect(sent.status).toBe(302);
    expect(sent.headers.get("Location")).toBe("/sign-in");
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("ends the session whose opening the API ended, and no other (decision 1494)", async () => {
    const cookie = await signIn();
    await env.DB.prepare("UPDATE sessions SET checked_at = 0").run();
    expect((await request("/", { headers: { Cookie: cookie } })).status).toBe(200);
    await env.DB.prepare("UPDATE sessions SET checked_at = 0").run();
    library.ended.add("opening-of-ticket-1");
    expect((await request("/", { headers: { Cookie: cookie } })).status).toBe(302);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("refuses a form posted from another site", async () => {
    const cookie = await signIn();
    expect(
      (await post("/runs", cookie, { workload: "repair" }, "https://evil.example")).status,
    ).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------

const REPAIR: Dataset<"repair"> = {
  workload: "repair",
  version: "v-test",
  description: "",
  shared: null,
  cases: Array.from({ length: 6 }, (_, i) => ({
    id: `page-${i}`,
    url: `https://example.com/${i}`,
    html: `<h1>Page ${i}</h1><p>Body ${i}</p>`,
    anchors: [`Page ${i}`, `Body ${i}`],
  })),
};

/** Steps run in place, as the Workflow would run them the first time. */
const steps = (names: string[] = []): Steps => ({
  async do(name, _config, callback) {
    names.push(name);
    return callback();
  },
});

function context(runner: Runner, overrides: Partial<RunContext> = {}): RunContext {
  return {
    db: env.DB,
    media: env.MEDIA,
    ai: env.AI,
    bench: { ...benchConfig(env), parallel: 2 },
    dataset: (async () => REPAIR) as RunContext["dataset"],
    runner: () => runner,
    library: () => library,
    now: () => Date.now(),
    ...overrides,
  };
}

const fakeModel =
  (calls: string[]): Runner =>
  async (model, body) => {
    calls.push(model);
    const user =
      (body as { messages: { role: string; content: string }[] }).messages.at(-1)?.content ?? "";
    const n = /example\.com\/(\d+)/.exec(user)?.[1];
    // The good model keeps both anchors; the weak one drops the body.
    const text = model === "@cf/test/good" ? `# Page ${n}\n\nBody ${n}` : `# Page ${n}`;
    return { response: text, usage: { prompt_tokens: 1000, completion_tokens: 100 } };
  };

async function newRun(
  budgetEur: number,
  candidates = ["@cf/test/chat", "@cf/test/good"],
): Promise<string> {
  const id = crypto.randomUUID();
  const plan: Plan = {
    workloads: {
      repair: candidates.map((model, i) => ({
        key: model,
        setting: chat(model, { input: 1, output: 1 }) as WorkloadSetting,
        baseline: i === 0,
      })),
    },
    base: BASE,
    datasets: { repair: { version: REPAIR.version, cases: REPAIR.cases.length } },
    judged: false,
    judgeModel: null,
  };
  await createRun(env.DB, {
    id,
    userId: "owner",
    plan,
    budget: Math.round(budgetEur * 1e6),
    casesTotal: candidates.length * REPAIR.cases.length,
    at: Date.now(),
  });
  return id;
}

describe("a run", () => {
  it("runs every case on every model, scores it, and spends what the calls cost", async () => {
    const calls: string[] = [];
    const id = await newRun(5);
    const names: string[] = [];
    await runBench(context(fakeModel(calls)), id, steps(names));
    const run = await getRun(env.DB, id);
    expect(run?.status).toBe("done");
    expect(run?.casesDone).toBe(12);
    expect(names).toContain("repair · @cf/test/good · page-3");
    const rows = await summaries(env.DB, id);
    const good = rows.find((r) => r.modelKey === "@cf/test/good");
    const weak = rows.find((r) => r.modelKey === "@cf/test/chat");
    expect(good?.score).toBe(1);
    expect(weak?.score).toBe(0.5);
    // 1,100 tokens a case at $1 per million, at 1 euro a dollar.
    expect(good?.cost).toBe(6 * 1100);
    expect(run?.spent_micro_eur).toBe(12 * 1100);
    const held = await env.DB.prepare("SELECT COUNT(*) AS n FROM reservations").first<{
      n: number;
    }>();
    expect(held?.n).toBe(0);
    const month = await env.DB.prepare("SELECT micro_eur FROM spend").first<{
      micro_eur: number;
    }>();
    expect(month?.micro_eur).toBe(12 * 1100);
  });

  it("stops at its budget: a case that cannot be held is not started", async () => {
    const calls: string[] = [];
    // Each repair case may cost up to about 0.008 EUR here, so 0.02 EUR holds two at a time.
    const id = await newRun(0.02);
    await runBench(context(fakeModel(calls)), id, steps());
    const run = await getRun(env.DB, id);
    expect(run?.status).toBe("budget");
    expect(run?.casesDone).toBeLessThan(12);
    expect(calls.length).toBe(run?.casesDone);
    expect(run?.spent_micro_eur).toBeLessThanOrEqual(run?.budget_micro_eur ?? 0);
  });

  it("runs each case on every model before the next, and offers no default from a partial run", async () => {
    const names: string[] = [];
    const id = await newRun(0.02);
    await runBench(context(fakeModel([])), id, steps(names));
    expect(names.filter((n) => n.startsWith("repair")).slice(0, 2)).toEqual([
      "repair · @cf/test/chat · page-0",
      "repair · @cf/test/good · page-0",
    ]);
    const cookie = await signIn();
    const page = await (await request(`/runs/${id}`, { headers: { Cookie: cookie } })).text();
    expect(page).not.toContain("Make default");
    expect(
      (await post(`/runs/${id}/w/repair/default`, cookie, { key: "@cf/test/good" })).status,
    ).toBe(404);
  });

  it("stops at the month's budget too, whatever the run's budget", async () => {
    const calls: string[] = [];
    const id = await newRun(5);
    const bench = benchConfig(env);
    await runBench(
      context(fakeModel(calls), {
        bench: { ...bench, parallel: 2, budget: { ...bench.budget, monthEur: 0.02 } },
      }),
      id,
      steps(),
    );
    expect((await getRun(env.DB, id))?.status).toBe("budget");
  });

  it("starts no further case once asked to stop", async () => {
    const calls: string[] = [];
    const id = await newRun(5);
    let n = 0;
    const stopping: Steps = {
      async do(name, _config, callback) {
        const out = await callback();
        if (name.startsWith("repair") && ++n === 2) await requestStop(env.DB, id);
        return out;
      },
    };
    await runBench(context(fakeModel(calls)), id, stopping);
    const run = await getRun(env.DB, id);
    expect(run?.status).toBe("stopped");
    expect(run?.casesDone).toBe(2);
  });

  it("never calls the model twice for a case whose result is written (a retried step)", async () => {
    const calls: string[] = [];
    const id = await newRun(5);
    await env.DB.prepare("UPDATE runs SET status = 'running' WHERE id = ?").bind(id).run();
    const run = await getRun(env.DB, id);
    if (!run) throw new Error("no run");
    const candidate = run.plan.workloads.repair?.[1];
    if (!candidate) throw new Error("no candidate");
    const ctx = context(fakeModel(calls));
    const item = REPAIR.cases[0];
    if (!item) throw new Error("no case");
    expect(await runCase(ctx, id, run.plan, "repair", candidate, item, null)).toBe("ok");
    expect(await runCase(ctx, id, run.plan, "repair", candidate, item, null)).toBe("ok");
    expect(calls).toHaveLength(1);
  });

  it("counts a hold left by an attempt that never settled as spent, then holds again", async () => {
    const calls: string[] = [];
    const id = await newRun(5);
    await env.DB.prepare("UPDATE runs SET status = 'running' WHERE id = ?").bind(id).run();
    const run = await getRun(env.DB, id);
    const candidate = run?.plan.workloads.repair?.[1];
    const item = REPAIR.cases[0];
    if (!run || !candidate || !item) throw new Error("no case");
    const month = new Date().toISOString().slice(0, 7);
    // The first attempt held 5,000 and called the model, then the Worker failed before settling.
    await env.DB.prepare(
      "INSERT INTO reservations (id, run_id, month, micro_eur, created_at) VALUES (?, ?, ?, 5000, 0)",
    )
      .bind(`${id}/repair/${candidate.key}/${item.id}`, id, month)
      .run();
    expect(
      await runCase(context(fakeModel(calls)), id, run.plan, "repair", candidate, item, null),
    ).toBe("ok");
    expect((await getRun(env.DB, id))?.spent_micro_eur).toBe(5000 + 1100);
    const spend = await env.DB.prepare("SELECT micro_eur FROM spend WHERE month = ?")
      .bind(month)
      .first<{ micro_eur: number }>();
    expect(spend?.micro_eur).toBe(5000 + 1100);
  });

  it("counts the holds a failed run leaves behind as spent when it ends", async () => {
    const id = await newRun(5);
    const month = new Date().toISOString().slice(0, 7);
    await env.DB.prepare(
      "INSERT INTO reservations (id, run_id, month, micro_eur, created_at) VALUES (?, ?, ?, 700, 0)",
    )
      .bind(`${id}/repair/x/page-0`, id, month)
      .run();
    await finishRun(env.DB, id, "failed", Date.now());
    expect((await getRun(env.DB, id))?.spent_micro_eur).toBe(700);
    const held = await env.DB.prepare("SELECT COUNT(*) AS n FROM reservations").first<{
      n: number;
    }>();
    expect(held?.n).toBe(0);
  });

  it("records a model that fails as a failed result and goes on", async () => {
    const id = await newRun(5);
    const failing: Runner = async () => {
      throw new Error("provider is down");
    };
    await runBench(context(failing), id, steps());
    const rows = await summaries(env.DB, id);
    expect(rows.every((r) => r.failed === 6 && r.score === 0)).toBe(true);
    expect((await getRun(env.DB, id))?.status).toBe("done");
  });

  it("plans and runs a run started from GitHub Actions with its request", async () => {
    const id = crypto.randomUUID();
    await runBench(context(fakeModel([])), id, steps(), {
      workloads: { repair: { models: ["@cf/test/other"], typed: "@cf/test/good 1 1" } },
      budgetEur: 2,
      judged: false,
    });
    const run = await getRun(env.DB, id);
    expect(run?.created_by).toBe("github-actions");
    expect(run?.status).toBe("done");
    expect(run?.plan.workloads.repair?.map((c) => c.key)).toEqual([
      "@cf/test/chat",
      "@cf/test/other",
      "@cf/test/good",
    ]);
    expect(run?.casesDone).toBe(18);
  });

  it("takes a request from Actions that leaves out a workload's models or typed lines (#280)", async () => {
    const id = crypto.randomUUID();
    await runBench(context(fakeModel([])), id, steps(), {
      workloads: { repair: { typed: "@cf/test/good 1 1" } },
      budgetEur: 2,
    } as never);
    expect((await getRun(env.DB, id))?.status).toBe("done");
  });

  it("refuses a request that is not a run, without creating one (#280)", async () => {
    const id = crypto.randomUUID();
    await expect(
      runBench(context(fakeModel([])), id, steps(), {
        workloads: { repair: {} },
        budgetEur: "two",
      } as never),
    ).rejects.toThrow(/not a run/);
    expect(await getRun(env.DB, id)).toBeNull();
  });

  it("refuses a request it cannot plan, without creating a run", async () => {
    const id = crypto.randomUUID();
    await expect(
      runBench(context(fakeModel([])), id, steps(), {
        workloads: { repair: { models: ["not/in-catalogue"], typed: "" } },
        budgetEur: 2,
        judged: false,
      }),
    ).rejects.toThrow(/not in the catalogue/);
    expect(await getRun(env.DB, id)).toBeNull();
  });

  it("fails a run whose dataset changed after it started", async () => {
    const id = await newRun(5);
    await runBench(
      context(fakeModel([]), {
        dataset: (async () => ({ ...REPAIR, version: "v-new" })) as RunContext["dataset"],
      }),
      id,
      steps(),
    );
    const run = await getRun(env.DB, id);
    expect(run?.status).toBe("failed");
    expect(run?.note).toContain("dataset changed");
  });
});

describe("the site", () => {
  it("settles a run its Workflow left when the runs page opens, and frees its hold (#280)", async () => {
    const cookie = await signIn();
    const id = await newRun(5);
    const month = new Date().toISOString().slice(0, 7);
    await env.DB.batch([
      env.DB.prepare("UPDATE runs SET status = 'running', created_at = ? WHERE id = ?").bind(
        Date.now() - 3_600_000,
        id,
      ),
      env.DB.prepare(
        "INSERT INTO reservations (id, run_id, month, micro_eur, created_at) VALUES (?, ?, ?, 900, 0)",
      ).bind(`${id}/repair/x/page-0`, id, month),
    ]);
    const errored = {
      ...testEnv(),
      RUNS: {
        async get() {
          return { status: async () => ({ status: "errored", error: { message: "boom" } }) };
        },
      },
    } as unknown as Env;
    const page = await app.request(
      new URL("/", ORIGIN).href,
      { headers: { Cookie: cookie } },
      errored,
    );
    expect(page.status).toBe(200);
    const run = await getRun(env.DB, id);
    expect(run?.status).toBe("failed");
    expect(run?.spent_micro_eur).toBe(900);
    const held = await env.DB.prepare("SELECT COUNT(*) AS n FROM reservations").first<{
      n: number;
    }>();
    expect(held?.n).toBe(0);
  });

  it("checks the runs checked longest ago, so live runs cannot hide an abandoned one (#280)", async () => {
    const cookie = await signIn();
    await env.DB.prepare(
      "UPDATE runs SET status = 'done' WHERE status IN ('queued', 'running', 'stopping')",
    ).run();
    const live: string[] = [];
    for (let n = 0; n < 22; n++) {
      const id = await newRun(5);
      await env.DB.prepare("UPDATE runs SET status = 'running', created_at = ? WHERE id = ?")
        .bind(Date.now() - 7_200_000 + n, id)
        .run();
      live.push(id);
    }
    const abandoned = await newRun(5);
    await env.DB.prepare("UPDATE runs SET status = 'running', created_at = ? WHERE id = ?")
      .bind(Date.now() - 3_600_000, abandoned)
      .run();
    const asked: string[] = [];
    const workflows = {
      ...testEnv(),
      RUNS: {
        async get(id: string) {
          asked.push(id);
          return {
            status: async () =>
              id === abandoned
                ? { status: "errored", error: { message: "boom" } }
                : { status: "running" },
          };
        },
      },
    } as unknown as Env;
    for (let load = 0; load < 6 && (await getRun(env.DB, abandoned))?.status !== "failed"; load++) {
      const page = await app.request(
        new URL("/", ORIGIN).href,
        { headers: { Cookie: cookie } },
        workflows,
      );
      expect(page.status).toBe(200);
    }
    expect((await getRun(env.DB, abandoned))?.status).toBe("failed");
    // No run is asked about twice within five minutes, and each load asks about at most five.
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked.length).toBeLessThanOrEqual(25);
    for (const id of live) expect((await getRun(env.DB, id))?.status).toBe("running");
  });

  it("refuses a run request naming an unknown workload, an unknown field or a budget below zero", () => {
    const ok = { workloads: { repair: { models: ["@cf/test/chat"] } }, budgetEur: 3 };
    expect(RunRequestInput.safeParse(ok).success).toBe(true);
    for (const bad of [
      { ...ok, workloads: { repiar: {} } },
      { ...ok, budgetEur: -1 },
      { ...ok, budgetEur: Number.POSITIVE_INFINITY },
      { ...ok, budget: 3 },
      { ...ok, workloads: { repair: { model: "@cf/test/chat" } } },
    ])
      expect(RunRequestInput.safeParse(bad).success).toBe(false);
  });

  it("starts a run from the form with the current model as baseline, as a Workflow instance", async () => {
    const cookie = await signIn();
    const estimate = await post("/runs", cookie, {
      workload: "repair",
      "model:repair": "@cf/test/other",
      "typed:repair": "provider/typed 0.5 2",
      budget: "3",
      action: "estimate",
    });
    expect(estimate.status).toBe(200);
    expect(await estimate.text()).toContain("At most");
    const started = await post("/runs", cookie, {
      workload: "repair",
      "model:repair": "@cf/test/other",
      "typed:repair": "provider/typed 0.5 2",
      budget: "3",
      action: "start",
    });
    expect(started.status).toBe(303);
    const id = started.headers.get("Location")?.split("/").pop() ?? "";
    expect(created).toEqual([{ id, params: { runId: id } }]);
    const run = await getRun(env.DB, id);
    expect(run?.plan.workloads.repair?.map((c) => [c.key, c.baseline])).toEqual([
      ["@cf/test/chat", true],
      ["@cf/test/other", false],
      ["provider/typed", false],
    ]);
    expect(run?.budget_micro_eur).toBe(3_000_000);
    const page = await request(`/runs/${id}`, { headers: { Cookie: cookie } });
    expect(await page.text()).toContain('http-equiv="refresh"');
  });

  it("refuses a typed-in model without a price, and a budget above the month's", async () => {
    const cookie = await signIn();
    const answer = await post("/runs", cookie, {
      workload: "repair",
      "typed:repair": "provider/unpriced",
      budget: "500",
      action: "start",
    });
    expect(answer.status).toBe(400);
    const text = await answer.text();
    expect(text).toContain("price in and out");
    expect(text).toContain("more than is left this month");
    expect(created).toHaveLength(0);
  });

  it("shows the comparison and a case side by side, and makes a model the default with its run", async () => {
    const cookie = await signIn();
    const id = await newRun(5);
    await runBench(context(fakeModel([])), id, steps());
    const compare = await (
      await request(`/runs/${id}/w/repair`, { headers: { Cookie: cookie } })
    ).text();
    expect(compare).toContain("@cf/test/good");
    expect(compare).toContain("Make default");
    const side = await request(`/runs/${id}/w/repair/c/page-2`, { headers: { Cookie: cookie } });
    expect(side.status).toBe(200);

    const confirm = await request(
      `/runs/${id}/w/repair/default?key=${encodeURIComponent("@cf/test/good")}`,
      {
        headers: { Cookie: cookie },
      },
    );
    expect(confirm.status).toBe(200);
    const made = await post(`/runs/${id}/w/repair/default`, cookie, { key: "@cf/test/good" });
    expect(made.status).toBe(303);
    expect(library.defaults).toEqual([
      {
        userId: "owner",
        workload: "repair",
        setting: chat("@cf/test/good", { input: 1, output: 1 }),
        source: { runId: id, score: 1, cases: 6, datasetVersion: "v-test" },
      },
    ]);
    // The baseline is already the default.
    expect(
      (await post(`/runs/${id}/w/repair/default`, cookie, { key: "@cf/test/chat" })).status,
    ).toBe(404);
  });

  it("keeps only the hash of a session token", async () => {
    const cookie = await signIn();
    const token = cookie.split("=")[1] ?? "";
    const row = await env.DB.prepare("SELECT token_hash FROM sessions").first<{
      token_hash: string;
    }>();
    expect(row?.token_hash).toBe(await sha256Hex(token));
  });
});

describe("media for a case (#280)", () => {
  it("is made once when the case's candidates ask for it together, and paid for once", async () => {
    let voiced = 0;
    const paid: number[] = [];
    const media = benchMedia(
      {
        AI: {
          run: async () => {
            voiced++;
            await new Promise((resolve) => setTimeout(resolve, 20));
            return new Uint8Array([1, 2, 3]);
          },
        } as unknown as Ai,
        MEDIA: env.MEDIA,
      },
      benchConfig(env),
      1,
      (microEur) => paid.push(microEur),
    );
    const c = {
      id: "spoken-once",
      kind: "spoken" as const,
      page: "p",
      language: "en",
      text: `A paragraph read aloud once, ${crypto.randomUUID()}.`,
    };
    const heard = await Promise.all([media.audio(c), media.audio(c), media.audio(c)]);
    expect(voiced).toBe(1);
    expect(paid).toHaveLength(1);
    expect(heard.every((bytes) => bytes.join() === "1,2,3")).toBe(true);
  });
});
