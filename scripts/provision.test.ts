import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import {
  type Api,
  BACKUP_DAYS,
  borrowedClasses,
  keepWhatIsLive,
  liveDatabase,
  provision,
  resourcesFor,
  withDatabaseId,
  withKvIds,
  withMoreIds,
  withoutMissingClasses,
} from "./provision.ts";

const config = readFileSync(new URL("../apps/api/wrangler.jsonc", import.meta.url), "utf8");
const mcpConfig = readFileSync(new URL("../apps/mcp/wrangler.jsonc", import.meta.url), "utf8");

const keeperConfig = readFileSync(
  new URL("../apps/keeper/wrangler.jsonc", import.meta.url),
  "utf8",
);

describe("resourcesFor", () => {
  it.each(["staging", "production"])("reads the %s resources from the API config", (env) => {
    expect(resourcesFor(config, env)).toEqual({
      worker: `library-api-${env}`,
      d1: `library-${env}-weur`,
      r2: [`library-${env}-snapshots`],
      queues: [`library-${env}-ingest`, `library-${env}-slow`, `library-${env}-dead`],
      vectorize: [`library-${env}-items`],
      kv: [],
    });
  });

  it.each(["staging", "production"])(
    "reads the %s resources from the MCP Worker's config",
    (env) => {
      // Only OAuth's KV namespace: the library's data stays with the API (decision 183).
      expect(resourcesFor(mcpConfig, env)).toEqual({
        worker: `library-mcp-${env}`,
        d1: null,
        r2: [],
        queues: [],
        vectorize: [],
        kv: [{ binding: "OAUTH_KV", title: `library-${env}-oauth-kv` }],
      });
    },
  );

  it("rejects an unknown environment", () => {
    expect(() => resourcesFor(config, "preview")).toThrow(/preview/);
  });
});

/** A fake Cloudflare account that records calls. */
function fakeAccount(existing: {
  d1?: boolean;
  r2?: boolean;
  queue?: boolean;
  index?: boolean;
  kv?: boolean;
  oldD1?: boolean;
  /** The database the live API Worker is bound to. */
  live?: string | 403 | undefined;
}) {
  const calls: string[] = [];
  const api: Api = async (method, path, body) => {
    calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
    if (method === "POST" && path === "/d1/database")
      return { status: 200, result: { uuid: "new-id" } };
    if (method === "POST" && path === "/storage/kv/namespaces")
      return { status: 200, result: { id: "new-kv" } };
    if (method === "POST" || method === "DELETE") return { status: 200, result: {} };
    if (path.startsWith("/d1/database"))
      return {
        status: 200,
        result: [
          ...(existing.d1 ? [{ name: "library-staging-weur", uuid: "old-id" }] : []),
          ...(existing.oldD1 ? [{ name: "library-staging", uuid: "west-id" }] : []),
        ].filter((db) => path.endsWith(`=${db.name}`)),
      };
    if (path.endsWith("/settings"))
      return existing.live === 403
        ? { status: 403, result: null }
        : existing.live
          ? { status: 200, result: { bindings: [{ type: "d1", name: "DB", id: existing.live }] } }
          : { status: 404, result: null };
    if (path.startsWith("/r2/buckets/")) return { status: existing.r2 ? 200 : 404, result: null };
    if (path.startsWith("/queues"))
      return {
        status: 200,
        result: existing.queue
          ? ["ingest", "slow", "dead"].map((name) => ({ queue_name: `library-staging-${name}` }))
          : [],
      };
    if (path.startsWith("/vectorize/")) return { status: existing.index ? 200 : 404, result: null };
    if (path.startsWith("/storage/kv/namespaces"))
      return {
        status: 200,
        result: existing.kv ? [{ id: "old-kv", title: "library-staging-oauth-kv" }] : [],
      };
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { api, calls };
}

/** Provisioning while the library's database is to be moved, as on 09/12/2026. */
const moving = (
  api: Api,
  wanted: ReturnType<typeof resourcesFor>,
  log: () => void,
  copy?: Parameters<typeof provision>[3],
  written?: Parameters<typeof provision>[4],
) =>
  provision(api, wanted, log, copy, written, {
    "library-staging-weur": { from: "library-staging", location: "weur" },
  });

describe("provision", () => {
  const resources = {
    ...resourcesFor(config, "staging"),
    kv: resourcesFor(mcpConfig, "staging").kv,
  };

  const noCopy = async () => ({});

  it("makes a lost library's database empty, and not from the copy an old move left", async () => {
    const { api, calls } = fakeAccount({
      oldD1: true,
      r2: true,
      queue: true,
      index: true,
      kv: true,
    });
    expect(await provision(api, resources, () => {}, noCopyEver)).toEqual({
      databaseId: "new-id",
      kvIds: { OAUTH_KV: "old-kv" },
    });
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([
      'POST /d1/database {"name":"library-staging-weur","primary_location_hint":"weur"}',
    ]);
  });

  it("creates every missing resource, with a 1024-dimension cosine index", async () => {
    const { api, calls } = fakeAccount({ oldD1: true });
    expect(await moving(api, resources, () => {}, noCopy)).toEqual({
      databaseId: "new-id",
      kvIds: { OAUTH_KV: "new-kv" },
      moved: {
        name: "library-staging-weur",
        from: "library-staging",
        fromId: "west-id",
        copied: {},
      },
    });
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([
      'POST /d1/database {"name":"library-staging-weur","primary_location_hint":"weur"}',
      'POST /r2/buckets {"name":"library-staging-snapshots","locationHint":"weur"}',
      'POST /queues {"queue_name":"library-staging-ingest"}',
      'POST /queues {"queue_name":"library-staging-slow"}',
      'POST /queues {"queue_name":"library-staging-dead"}',
      'POST /vectorize/v2/indexes {"name":"library-staging-items","config":{"dimensions":1024,"metric":"cosine"}}',
      'POST /storage/kv/namespaces {"title":"library-staging-oauth-kv"}',
    ]);
  });

  it("creates nothing when everything exists, and returns the existing database ID", async () => {
    const { api, calls } = fakeAccount({ d1: true, r2: true, queue: true, index: true, kv: true });
    expect(await moving(api, resources, () => {})).toEqual({
      databaseId: "old-id",
      kvIds: { OAUTH_KV: "old-kv" },
    });
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });

  it("looks for no database when the Worker has none", async () => {
    const { api, calls } = fakeAccount({ kv: true });
    expect(await provision(api, resourcesFor(mcpConfig, "staging"), () => {})).toEqual({
      databaseId: null,
      kvIds: { OAUTH_KV: "old-kv" },
    });
    expect(calls.some((c) => c.includes("/d1/"))).toBe(false);
  });
});

describe("keepWhatIsLive (decision 1537)", () => {
  /** An account where the live Worker has these bindings; it refuses anything but reading. */
  const account =
    (bindings: Record<string, string>[] | 404 | 403, names: Record<string, string> = {}): Api =>
    async (method, path) => {
      expect(method).toBe("GET");
      if (path.endsWith("/settings"))
        return typeof bindings === "number"
          ? { status: bindings, result: null }
          : { status: 200, result: { bindings } };
      const name = names[path.split("/").at(-1) as string];
      if (!name) return { status: 404, result: null };
      return { status: 200, result: path.startsWith("/d1/") ? { name } : { title: name } };
    };
  const live = [
    { type: "d1", name: "DB", id: "one" },
    { type: "r2_bucket", name: "SNAPSHOTS", bucket_name: "library-staging-snapshots" },
    { type: "vectorize", name: "VECTORS", index_name: "library-staging-items" },
    { type: "queue", name: "INGEST", queue_name: "library-staging-ingest" },
  ];
  const names = { one: "library-staging-weur" };

  it("lets a deploy through that names what the live Worker uses", async () => {
    await keepWhatIsLive(account(live, names), config, "staging");
    const kv = [{ type: "kv_namespace", name: "OAUTH_KV", namespace_id: "kv" }];
    await keepWhatIsLive(account(kv, { kv: "library-staging-oauth-kv" }), mcpConfig, "staging");
  });

  it("stops one that names another database, bucket, index, queue or namespace", async () => {
    for (const name of [
      "library-staging-weur",
      "library-staging-snapshots",
      "library-staging-items",
      "library-staging-ingest",
    ]) {
      const changed = config.replaceAll(`"${name}"`, `"${name}-2"`);
      await expect(keepWhatIsLive(account(live, names), changed, "staging"), name).rejects.toThrow(
        `library-api-staging uses ${name} as`,
      );
    }
    const kv = [{ type: "kv_namespace", name: "OAUTH_KV", namespace_id: "kv" }];
    await expect(
      keepWhatIsLive(account(kv, { kv: "library-other" }), mcpConfig, "staging"),
    ).rejects.toThrow("uses library-other as OAUTH_KV");
  });

  it("lets through what is meant, what is new and what is lost", async () => {
    const changed = config.replaceAll(/"(library-staging-(?:weur|snapshots))"/g, '"$1-2"');
    const moves = { "library-staging-weur-2": { from: "library-staging-weur", location: "weur" } };
    const replaced = {
      "library-staging-snapshots-2": { from: "library-staging-snapshots", decision: 9999 },
    };
    await keepWhatIsLive(account(live, names), changed, "staging", replaced, moves);
    // An entry that is left behind lets no other resource go.
    await expect(
      keepWhatIsLive(account(live, { one: "another" }), changed, "staging", replaced, moves),
    ).rejects.toThrow("uses another as DB");
    const elsewhere = live.map((b) => (b.bucket_name ? { ...b, bucket_name: "another" } : b));
    await expect(
      keepWhatIsLive(account(elsewhere, names), changed, "staging", replaced, moves),
    ).rejects.toThrow("uses another as SNAPSHOTS");
    // A first deploy, a binding the live Worker does not have yet, and a database that is gone.
    await keepWhatIsLive(account(404), changed, "staging");
    await keepWhatIsLive(account([]), changed, "staging");
    await keepWhatIsLive(account(live), config, "staging");
  });

  it("stops when it cannot tell", async () => {
    await expect(keepWhatIsLive(account(403), config, "staging")).rejects.toThrow("Cannot read");
  });

  it("is asked before anything is created", () => {
    const source = readFileSync(new URL("./provision.ts", import.meta.url), "utf8");
    const main = source.slice(source.indexOf("async function main()"));
    const asked = main.indexOf("await keepWhatIsLive(");
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThan(main.indexOf("await provision("));
  });
});

describe("provision, moving the database (decision 410)", () => {
  const resources = resourcesFor(config, "staging");

  it("creates the moved database in its region and copies the old one into it", async () => {
    const { api } = fakeAccount({ oldD1: true, r2: true, queue: true, index: true });
    const copies: string[] = [];
    const copy = async (_: Api, from: string, to: string) => {
      copies.push(`${from} -> ${to}`);
      return {};
    };
    expect((await moving(api, resources, () => {}, copy)).databaseId).toBe("new-id");
    expect(copies).toEqual(["west-id -> new-id"]);
  });

  it("copies nothing once the live Worker uses the moved database", async () => {
    const { api } = fakeAccount({
      d1: true,
      oldD1: true,
      live: "old-id",
      r2: true,
      queue: true,
      index: true,
    });
    const copy = async () => {
      throw new Error("copied again");
    };
    expect((await moving(api, resources, () => {}, copy)).databaseId).toBe("old-id");
  });

  const live = { d1: true, oldD1: true, live: "west-id", r2: true, queue: true, index: true };

  it("copies again over a copy that is not live and took no writes", async () => {
    // A deploy that copied and then failed: the old database stayed live and moved on.
    const { api, calls } = fakeAccount(live);
    const untouched = async () => [];
    const copies: string[] = [];
    const copy = async (_: Api, from: string, to: string) => {
      copies.push(`${from} -> ${to}`);
      return {};
    };
    expect((await moving(api, resources, () => {}, copy, untouched)).databaseId).toBe("new-id");
    expect(calls).toContain("DELETE /d1/database/old-id");
    expect(copies).toEqual(["west-id -> new-id"]);
  });

  it("deletes nothing and stops when a copy that is not live took writes, or cannot tell", async () => {
    // After a rollback past the move the copy holds the newer writes: a person decides.
    for (const [state, written, message] of [
      [
        live,
        async () => ["items", "changes"],
        /took writes after it was copied, in: items, changes/,
      ],
      [{ ...live, live: undefined }, async () => ["items"], /in: items/],
      [live, async () => null, /does not say what it was copied from/],
    ] as const) {
      const { api, calls } = fakeAccount(state);
      await expect(moving(api, resources, () => {}, noCopyEver, written)).rejects.toThrow(message);
      expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    }
  });

  it("copies again when the old database changed during the copy", async () => {
    const { api, calls } = fakeAccount({ oldD1: true, r2: true, queue: true, index: true });
    let tries = 0;
    const copy = async () => {
      if (++tries < 3) throw new Error("Copy is incomplete: job_runs (5 rows, copied 4)");
      return {};
    };
    expect((await moving(api, resources, () => {}, copy)).databaseId).toBe("new-id");
    expect(tries).toBe(3);
    expect(calls.filter((c) => c.startsWith("DELETE"))).toHaveLength(2);
  });

  it("stops when it cannot tell which database the live Worker uses", async () => {
    const { api } = fakeAccount({ d1: true, oldD1: true, live: 403 });
    await expect(moving(api, resources, () => {}, noCopyEver)).rejects.toThrow(/bindings/);
  });

  it("deletes a half-made copy, so the next deploy starts again", async () => {
    const { api, calls } = fakeAccount({ oldD1: true });
    const copy = async () => {
      throw new Error("Copy is incomplete: items (9 rows, copied 8)");
    };
    await expect(moving(api, resources, () => {}, copy)).rejects.toThrow(/incomplete/);
    expect(calls).toContain("DELETE /d1/database/new-id");
  });

  it("refuses to start an empty database when there is nothing to copy", async () => {
    const { api, calls } = fakeAccount({});
    await expect(moving(api, resources, () => {}, noCopyEver)).rejects.toThrow(/library-staging/);
    expect(calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
  });
});

describe("liveDatabase", () => {
  it("names the database the live Worker is bound to, even mid-move", async () => {
    const { api } = fakeAccount({ live: "west-id" });
    expect(await liveDatabase(api, "library-api-staging")).toBe("west-id");
  });

  it("refuses when the Worker is not deployed", async () => {
    const { api } = fakeAccount({});
    await expect(liveDatabase(api, "library-api-staging")).rejects.toThrow(/not deployed/);
  });
});

const noCopyEver = async () => {
  throw new Error("should not copy");
};

describe("withDatabaseId", () => {
  it("sets only the chosen environment's database ID and keeps comments", () => {
    const updated = withDatabaseId(config, "staging", "abc-123");
    expect(updated).toContain("// API Worker.");
    expect(resourcesFor(updated, "staging").d1).toBe("library-staging-weur");
    expect(updated.match(/"database_id": "abc-123"/g)).toHaveLength(1);
    expect(updated).toContain('"database_id": "PROVISIONED_IN_CI"'); // production untouched
  });
});

describe("withKvIds", () => {
  it("sets only the chosen environment's KV namespace IDs", () => {
    const updated = withKvIds(mcpConfig, "production", { OAUTH_KV: "kv-123" });
    expect(updated.match(/"id": "kv-123"/g)).toHaveLength(1);
    expect(updated).toMatch(/"production"[\s\S]*"id": "kv-123"/);
    expect(() => withKvIds(mcpConfig, "staging", {})).toThrow(/OAUTH_KV/);
  });
});

describe("the keeper's resources (docs/backups.md)", () => {
  /** An account that holds these databases and buckets, and records what is made. */
  function account(databases: string[], buckets: string[] = []) {
    const writes: { call: string; body: unknown }[] = [];
    const api: Api = async (method, path, body) => {
      if (method !== "GET") writes.push({ call: `${method} ${path}`, body });
      if (method === "POST" && path === "/d1/database")
        return { status: 200, result: { uuid: `id of ${(body as { name: string }).name}` } };
      if (path.startsWith("/d1/database?name="))
        return {
          status: 200,
          result: databases
            .filter((name) => path.endsWith(`=${name}`))
            .map((name) => ({ name, uuid: `id of ${name}` })),
        };
      if (method === "GET" && path.startsWith("/r2/buckets/"))
        return { status: buckets.includes(path.split("/")[3] ?? "") ? 200 : 404, result: null };
      return { status: 200, result: {} };
    };
    return { api, writes };
  }

  it.each(["staging", "production"])(
    "reaches the members' stores in %s, a class of that environment's API",
    async (env) => {
      expect(borrowedClasses(keeperConfig, env)).toEqual([resourcesFor(config, env).worker]);
      const bound = (text: string) =>
        (parse(text) as { env: Record<string, { durable_objects?: unknown }> }).env[env]
          ?.durable_objects;
      expect(bound(keeperConfig)).toEqual({
        bindings: [
          { name: "MEMBER_STORE", class_name: "MemberStore", script_name: `library-api-${env}` },
        ],
      });
      const asked: string[] = [];
      const answering =
        (status: number): Api =>
        async (method, path) => {
          asked.push(`${method} ${path}`);
          return { status, result: {} };
        };
      // The API is there: the configuration is deployed as it is.
      expect(await withoutMissingClasses(answering(200), keeperConfig, env, () => {})).toBe(
        keeperConfig,
      );
      expect(asked).toEqual([`GET /workers/scripts/library-api-${env}/settings`]);
      // An environment that is being made has no API yet, and a binding to it refuses the deploy.
      const said: string[] = [];
      const first = await withoutMissingClasses(answering(404), keeperConfig, env, (line) =>
        said.push(line),
      );
      expect(bound(first)).toBeUndefined();
      expect(said).toHaveLength(1);
      // Nothing else of the configuration changed, and the other environment keeps its binding.
      expect({
        ...(parse(first) as { env: Record<string, object> }).env[env],
        durable_objects: 1,
      }).toEqual({
        ...(parse(keeperConfig) as { env: Record<string, object> }).env[env],
        durable_objects: 1,
      });
      const other = env === "staging" ? "production" : "staging";
      expect(
        (parse(first) as { env: Record<string, { durable_objects?: unknown }> }).env[other]
          ?.durable_objects,
      ).toBeDefined();
      // An answer that says neither stops the deploy.
      await expect(
        withoutMissingClasses(answering(500), keeperConfig, env, () => {}),
      ).rejects.toThrow();
    },
  );

  it("is not bound to the stores on a developer's machine, where no library is in one", () => {
    expect((parse(keeperConfig) as { durable_objects?: unknown }).durable_objects).toBeUndefined();
  });

  it.each(["staging", "production"])("are the API's own database and bucket in %s", (env) => {
    const keeper = resourcesFor(keeperConfig, env);
    const api = resourcesFor(config, env);
    expect(keeper.borrowedD1).toEqual([{ binding: "LIBRARY_DB", name: api.d1 }]);
    expect(keeper.r2).toEqual([...api.r2, `library-${env}-backups`]);
    expect(keeper.d1).toBe(`library-keeper-${env}`);
    expect(keeper.moreD1).toEqual([{ binding: "TRIAL", name: `library-trial-${env}` }]);
  });

  it("are out of every other Worker's reach", () => {
    for (const app of ["admin", "api", "bench", "feeds", "mcp", "shared"]) {
      const text = readFileSync(new URL(`../apps/${app}/wrangler.jsonc`, import.meta.url), "utf8");
      expect(text, app).not.toMatch(/-backups"/);
    }
  });

  it("are made, except the library's database, which is only looked up", async () => {
    const { api, writes } = account(["library-staging-weur", "library-staging"]);
    const ids = await provision(api, resourcesFor(keeperConfig, "staging"), () => {});
    expect(ids).toMatchObject({
      databaseId: "id of library-keeper-staging",
      moreIds: { TRIAL: "id of library-trial-staging", LIBRARY_DB: "id of library-staging-weur" },
    });
    expect(ids.moved).toBeUndefined();
    expect(writes.map((w) => w.body)).not.toContainEqual(
      expect.objectContaining({ name: "library-staging-weur" }),
    );
    expect(writes.some((w) => w.call.startsWith("DELETE"))).toBe(false);
    // Each of them holds members' data for a while: in Western Europe, as the privacy policy says.
    const made = writes.filter((w) => w.call.startsWith("POST"));
    expect(made).toHaveLength(4);
    for (const { call, body } of made)
      expect(body, call).toMatchObject(
        call.includes("/d1/") ? { primary_location_hint: "weur" } : { locationHint: "weur" },
      );
    const text = withMoreIds(
      withDatabaseId(keeperConfig, "staging", ids.databaseId as string),
      "staging",
      ids.moreIds ?? {},
    );
    expect(text.match(/"database_id": "id of [^"]*"/g)).toEqual([
      '"database_id": "id of library-keeper-staging"',
      '"database_id": "id of library-trial-staging"',
      '"database_id": "id of library-staging-weur"',
    ]);
  });

  it("are refused while the library has no database", async () => {
    const { api } = account(["library-staging"]);
    await expect(provision(api, resourcesFor(keeperConfig, "staging"), () => {})).rejects.toThrow(
      "library-staging-weur does not exist",
    );
  });

  it("lock each day's backup and end it, and touch no rule of the library's own bucket", async () => {
    const { api, writes } = account(
      ["library-staging-weur"],
      ["library-staging-snapshots", "library-staging-backups"],
    );
    await provision(api, resourcesFor(keeperConfig, "staging"), () => {});
    const rules = writes.filter((w) => w.call.startsWith("PUT /r2/"));
    expect(rules.map((w) => w.call)).toEqual([
      "PUT /r2/buckets/library-staging-backups/lock",
      "PUT /r2/buckets/library-staging-backups/lifecycle",
    ]);
    const [lock, lifecycle] = rules.map((w) => w.body) as [
      { rules: { prefix: string; condition: { maxAgeSeconds: number } }[] },
      { rules: { conditions: { prefix: string }; deleteObjectsTransition?: unknown }[] },
    ];
    // Only what is written once is locked: copies of files follow the library.
    expect(lock.rules).toHaveLength(1);
    expect(lock.rules[0]?.prefix).toBe("db/");
    expect(lock.rules[0]?.condition.maxAgeSeconds).toBeLessThan(BACKUP_DAYS * 86_400);
    const ends = lifecycle.rules.filter((r) => r.deleteObjectsTransition);
    // With a day for the backup to notice and a day for R2 to delete, within what members are told.
    expect(BACKUP_DAYS + 2).toBeLessThanOrEqual(30);
    expect(ends.map((r) => r.conditions.prefix)).toEqual(["db/", "gone/"]);
  });
});
