/**
 * Creates the Cloudflare resources a Worker needs in an environment, if they do not exist yet, and
 * writes the D1 database IDs and KV namespace IDs into its Wrangler config in the CI workspace
 * (never committed). Runs once per Worker that has any.
 *
 * Runs only in GitHub Actions, with CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID from secrets.
 * Usage: node scripts/provision.ts <staging|production> [path/to/wrangler.jsonc]
 *
 * Resource names come from the environment's section of the Worker's wrangler.jsonc, so that file
 * stays the single source of truth. Endpoints match the ones Wrangler itself calls.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { applyEdits, modify, parse } from "jsonc-parser";
import {
  copyDatabase,
  LOCATION,
  MOVE_CHECK,
  MOVES,
  type MoveCheck,
  type Moves,
  writtenSinceCopy,
} from "./move-database.ts";

/** Decision 80: the index is created before the embedding model is chosen (milestone 5). */
export const VECTORIZE_DIMENSIONS = 1024;
export const VECTORIZE_METRIC = "cosine";

export type Resources = {
  /** The Worker's name in this environment, such as `library-api-staging`. */
  worker: string | null;
  /** The Worker's own D1 database, or null for a Worker without one (the MCP Worker). */
  d1: string | null;
  /** Further databases of its own, by binding: the keeper's trial database. */
  moreD1?: { binding: string; name: string }[];
  /**
   * Another Worker's database, by binding (LIBRARY_DB, the keeper's way to the library). It is
   * only looked up: the Worker it belongs to creates and moves it.
   */
  borrowedD1?: { binding: string; name: string }[];
  r2: string[];
  queues: string[];
  vectorize: string[];
  /** KV namespaces by binding, with the title the namespace is found by. */
  kv: { binding: string; title: string }[];
};

/** A KV namespace's title: `library-<environment>-<binding>`, such as `library-staging-oauth-kv`. */
export function kvTitle(environment: string, binding: string): string {
  return `library-${environment}-${binding.toLowerCase().replaceAll("_", "-")}`;
}

type EnvConfig = {
  name?: string;
  d1_databases?: { binding: string; database_name: string }[];
  r2_buckets?: { binding: string; bucket_name: string }[];
  queues?: {
    producers?: { binding: string; queue: string }[];
    consumers?: { queue: string }[];
  };
  vectorize?: { binding: string; index_name: string }[];
  kv_namespaces?: { binding: string }[];
};

/** The binding of a database that belongs to another Worker. */
export const BORROWED = "LIBRARY_DB";

/** What a backup bucket's name ends in: it gets rules of its own (`keepBackups`). */
const BACKUP_BUCKET = /-backups$/;

export function resourcesFor(configText: string, environment: string): Resources {
  const config = parse(configText) as { env?: Record<string, EnvConfig> };
  const env = config.env?.[environment];
  if (!env) throw new Error(`No "${environment}" environment in wrangler config`);
  const databases = env.d1_databases ?? [];
  const [first, ...more] = databases.filter((db) => db.binding !== BORROWED);
  const borrowed = databases.filter((db) => db.binding === BORROWED);
  const named = (list: typeof databases) =>
    list.map((db) => ({ binding: db.binding, name: db.database_name }));
  const queues = new Set([
    ...(env.queues?.producers ?? []).map((q) => q.queue),
    ...(env.queues?.consumers ?? []).map((q) => q.queue),
  ]);
  return {
    worker: env.name ?? null,
    d1: first?.database_name ?? null,
    ...(more.length ? { moreD1: named(more) } : {}),
    ...(borrowed.length ? { borrowedD1: named(borrowed) } : {}),
    r2: (env.r2_buckets ?? []).map((b) => b.bucket_name),
    queues: [...queues],
    vectorize: (env.vectorize ?? []).map((v) => v.index_name),
    kv: (env.kv_namespaces ?? []).map((n) => ({
      binding: n.binding,
      title: kvTitle(environment, n.binding),
    })),
  };
}

export type Api = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<ApiResponse>;
export type ApiResponse = { status: number; result: unknown };

export function cloudflareApi(token: string, accountId: string, fetchImpl = fetch): Api {
  return async (method, path, body) => {
    const init: RequestInit = {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await fetchImpl(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}${path}`,
      init,
    );
    const json = (await response.json()) as { success: boolean; result: unknown; errors: unknown };
    if (!response.ok && response.status !== 404) {
      throw new Error(
        `${method} ${path} failed (${response.status}): ${JSON.stringify(json.errors)}`,
      );
    }
    return { status: response.status, result: json.result };
  };
}

type Log = (line: string) => void;

export type Provisioned = {
  databaseId: string | null;
  /** The IDs of `moreD1` and `borrowedD1`, by binding. */
  moreIds?: Record<string, string>;
  /** Set when this run copied a database, for the check after the new API is live. */
  moved?: MoveCheck;
  /** KV namespace IDs by binding. */
  kvIds: Record<string, string>;
};

async function findDatabase(api: Api, name: string): Promise<string | null> {
  const databases = (await api("GET", `/d1/database?name=${encodeURIComponent(name)}`)).result as {
    name: string;
    uuid: string;
  }[];
  return databases.find((db) => db.name === name)?.uuid ?? null;
}

async function findOrCreateDatabase(api: Api, name: string, log: Log): Promise<string> {
  const existing = await findDatabase(api, name);
  if (existing) {
    log(`D1 ${name}: exists`);
    return existing;
  }
  const created = (await api("POST", "/d1/database", { name, primary_location_hint: LOCATION }))
    .result as { uuid: string };
  log(`D1 ${name}: created`);
  return created.uuid;
}

/**
 * A database in MOVES starts as a copy of the one it replaces, in its new region (decision 410).
 * The copy is made again on every deploy until the live Worker uses it: a deploy that copied and
 * then failed leaves a copy that the old database has since moved past.
 */
async function moveDatabase(
  api: Api,
  name: string,
  move: { from: string; location: string },
  worker: string | null,
  log: Log,
  copy: typeof copyDatabase,
  written: typeof writtenSinceCopy,
): Promise<{ id: string; moved?: MoveCheck }> {
  const old = await findDatabase(api, move.from);
  let existing = await findDatabase(api, name);
  if (existing && old) {
    // A copy the live Worker uses is the library now. One it does not use is made again while it
    // has taken no writes since the copy (a deploy that copied and then failed: the old database
    // stayed live and moved on). One that took writes was live once (a rollback past the move),
    // so a person decides. Nothing here deletes a database that may have taken writes. A data
    // migration on the copy also reads as a write: that case stops too, on the safe side.
    let bindings: { type: string; id?: string; database_id?: string }[] = [];
    if (worker) {
      const live = await api("GET", `/workers/scripts/${worker}/settings`);
      // 404: the Worker was never deployed. Anything else unreadable stops the deploy.
      if (live.status !== 200 && live.status !== 404)
        throw new Error(`Cannot read ${worker}'s bindings (${live.status})`);
      if (live.status === 200)
        bindings = (live.result as { bindings?: typeof bindings }).bindings ?? [];
    }
    if (!bindings.some((b) => b.type === "d1" && (b.id ?? b.database_id) === existing)) {
      const changed = await written(api, existing);
      if (changed === null || changed.length > 0)
        throw new Error(
          `D1 ${name} exists but is not live, and ${changed ? `took writes after it was copied, in: ${changed.join(", ")}` : "does not say what it was copied from"}. ` +
            `Decide which holds the library: delete ${name} to copy ${move.from} again (as after a failed deploy whose migrations changed rows), or deploy to put it live.`,
        );
      // It never served the library, so the old database is the newer one: copy it again.
      log(`D1 ${name}: not live and never written to; copying ${move.from} again`);
      await api("DELETE", `/d1/database/${existing}`);
      existing = null;
    }
  }
  if (existing) {
    log(`D1 ${name}: exists`);
    return { id: existing };
  }
  if (!old) throw new Error(`D1 ${move.from} to copy into ${name} does not exist`);
  // The old API keeps writing while the copy runs (the cron trigger's job rows, queue consumers),
  // and a write during the copy fails its final comparison: try again a few times.
  for (let attempt = 1; ; attempt++) {
    const created = (
      await api("POST", "/d1/database", { name, primary_location_hint: move.location })
    ).result as { uuid: string };
    log(`D1 ${name}: created in ${move.location}, copying ${move.from} (attempt ${attempt})`);
    try {
      const copied = await copy(api, old, created.uuid, log);
      return { id: created.uuid, moved: { name, from: move.from, fromId: old, copied } };
    } catch (error) {
      // No half-made copy is left behind; were this to fail, the next deploy copies again anyway.
      await api("DELETE", `/d1/database/${created.uuid}`).catch((e: unknown) =>
        log(`D1 ${name}: could not delete the failed copy: ${String(e)}`),
      );
      const raced = error instanceof Error && error.message.startsWith("Copy is incomplete");
      if (!raced || attempt >= COPY_ATTEMPTS) throw error;
      log(`D1 ${name}: ${error.message}; copying again`);
    }
  }
}

const COPY_ATTEMPTS = 3;

/**
 * A new name for a bucket, an index, a queue or a KV namespace that a live Worker already has under
 * another: the new name, the old one it takes the place of, and the decision that says what becomes of
 * what the old one holds. A database that moves goes in `MOVES` instead, which copies it.
 */
type Replaced = Record<string, { from: string; decision: number }>;
export const REPLACED: Replaced = {};

/**
 * Stops a deploy that would give a live Worker another resource than the one it uses (decision
 * 1537). What a configuration names and Cloudflare does not have is created, empty: one word changed
 * in a `wrangler.jsonc` would otherwise open an empty library to every member, with every check
 * green. A Worker that was never deployed has nothing to lose, a new binding is no replacement, and a
 * database that is gone may be made again under its own name (docs/backups.md).
 */
export async function keepWhatIsLive(
  api: Api,
  configText: string,
  environment: string,
  replaced: Replaced = REPLACED,
  moves: Moves = MOVES,
): Promise<void> {
  const env = (parse(configText) as { env?: Record<string, EnvConfig> }).env?.[environment];
  const worker = env?.name;
  if (!env || !worker) return;
  const live = await api("GET", `/workers/scripts/${worker}/settings`);
  if (live.status === 404) return;
  if (live.status !== 200) throw new Error(`Cannot read ${worker}'s bindings (${live.status})`);
  const bindings = (live.result as { bindings?: Record<string, string>[] }).bindings ?? [];
  const wanted = [
    ...(env.d1_databases ?? []).map((d) => ["d1", d.binding, d.database_name]),
    ...(env.r2_buckets ?? []).map((b) => ["r2_bucket", b.binding, b.bucket_name]),
    ...(env.vectorize ?? []).map((v) => ["vectorize", v.binding, v.index_name]),
    ...(env.queues?.producers ?? []).map((q) => ["queue", q.binding, q.queue]),
    ...(env.kv_namespaces ?? []).map((n) => [
      "kv_namespace",
      n.binding,
      kvTitle(environment, n.binding),
    ]),
  ] as [string, string, string][];
  for (const [type, binding, name] of wanted) {
    const held = bindings.find((b) => b.type === type && b.name === binding);
    if (!held) continue;
    const now = await nameOf(api, held);
    // An entry lets its own old name go and no other, so one left behind excuses nothing later.
    const meant = (type === "d1" ? moves : replaced)[name]?.from;
    if (now !== null && now !== name && now !== meant)
      throw new Error(
        `${worker} uses ${now} as ${binding}, and its configuration names ${name}: a deploy would leave what is in ${now} behind. ` +
          `Put the name back, or say that it is meant: a database in MOVES (scripts/move-database.ts), anything else in REPLACED (scripts/provision.ts).`,
      );
  }
}

/** The name of what a live binding points to; null when that is no longer there. */
async function nameOf(api: Api, held: Record<string, string>): Promise<string | null> {
  if (held.type === "r2_bucket") return held.bucket_name ?? null;
  if (held.type === "vectorize") return held.index_name ?? null;
  if (held.type === "queue") return held.queue_name ?? null;
  const d1 = held.type === "d1";
  const found = await api(
    "GET",
    d1
      ? `/d1/database/${held.id ?? held.database_id}`
      : `/storage/kv/namespaces/${held.namespace_id}`,
  );
  if (found.status === 404) return null;
  const { name, title } = found.result as { name?: string; title?: string };
  return (d1 ? name : title) ?? null;
}

/** Ensures every resource exists. Returns the IDs the config needs. Safe to run on every deploy. */
export async function provision(
  api: Api,
  resources: Resources,
  log: Log,
  copy: typeof copyDatabase = copyDatabase,
  written: typeof writtenSinceCopy = writtenSinceCopy,
  moves: Moves = MOVES,
): Promise<Provisioned> {
  let databaseId: string | null = null;
  let moved: MoveCheck | undefined;
  if (resources.d1) {
    const move = moves[resources.d1];
    if (move) {
      const result = await moveDatabase(
        api,
        resources.d1,
        move,
        resources.worker,
        log,
        copy,
        written,
      );
      databaseId = result.id;
      moved = result.moved;
    } else databaseId = await findOrCreateDatabase(api, resources.d1, log);
  }

  const moreIds: Record<string, string> = {};
  for (const { binding, name } of resources.moreD1 ?? [])
    moreIds[binding] = await findOrCreateDatabase(api, name, log);
  for (const { binding, name } of resources.borrowedD1 ?? []) {
    const id = await findDatabase(api, name);
    if (!id) throw new Error(`D1 ${name} does not exist: provision the Worker it belongs to first`);
    log(`D1 ${name}: found`);
    moreIds[binding] = id;
  }

  for (const bucket of resources.r2) {
    if ((await api("GET", `/r2/buckets/${bucket}`)).status === 404) {
      await api("POST", "/r2/buckets", { name: bucket, locationHint: LOCATION });
      log(`R2 ${bucket}: created`);
    } else {
      log(`R2 ${bucket}: exists`);
    }
    if (BACKUP_BUCKET.test(bucket)) await keepBackups(api, bucket, log);
  }

  for (const queue of resources.queues) {
    const found = (await api("GET", `/queues?name=${encodeURIComponent(queue)}`)).result as {
      queue_name: string;
    }[];
    if (found.some((q) => q.queue_name === queue)) {
      log(`Queue ${queue}: exists`);
    } else {
      await api("POST", "/queues", { queue_name: queue });
      log(`Queue ${queue}: created`);
    }
  }

  for (const index of resources.vectorize) {
    if ((await api("GET", `/vectorize/v2/indexes/${index}`)).status === 404) {
      await api("POST", "/vectorize/v2/indexes", {
        name: index,
        config: { dimensions: VECTORIZE_DIMENSIONS, metric: VECTORIZE_METRIC },
      });
      log(`Vectorize ${index}: created (${VECTORIZE_DIMENSIONS} dimensions, ${VECTORIZE_METRIC})`);
    } else {
      log(`Vectorize ${index}: exists`);
    }
  }

  const kvIds: Record<string, string> = {};
  for (const { binding, title } of resources.kv) {
    let id: string | undefined;
    for (let page = 1; !id; page++) {
      const found = (await api("GET", `/storage/kv/namespaces?per_page=100&page=${page}`))
        .result as { id: string; title: string }[];
      id = found.find((n) => n.title === title)?.id;
      if (found.length < 100) break;
    }
    if (id) {
      log(`KV ${title}: exists`);
    } else {
      id = ((await api("POST", "/storage/kv/namespaces", { title })).result as { id: string }).id;
      log(`KV ${title}: created`);
    }
    kvIds[binding] = id;
  }

  return {
    databaseId,
    kvIds,
    ...(Object.keys(moreIds).length ? { moreIds } : {}),
    ...(moved ? { moved } : {}),
  };
}

/**
 * Days a day's backup is kept, and a file the library no longer has (docs/backups.md). Members are
 * told that a deleted thing is out of every copy 30 days later: the night's backup finds a file
 * gone up to a day late, and R2 deletes within a day of a rule's time.
 */
export const BACKUP_DAYS = 28;
const DAY_SECONDS = 86_400;

/**
 * The backup bucket's own rules (decision 1072). A day's rows cannot be overwritten or deleted by
 * anyone who holds the bucket, the keeper included, until the day before they run out: a lock goes
 * before a lifecycle rule, so with the same number of days the deletion could come a day late. The
 * copies of files are not locked, since they follow the library.
 */
export async function keepBackups(api: Api, bucket: string, log: Log): Promise<void> {
  await api("PUT", `/r2/buckets/${bucket}/lock`, {
    rules: [
      {
        id: "keep-each-day",
        enabled: true,
        prefix: "db/",
        condition: { type: "Age", maxAgeSeconds: (BACKUP_DAYS - 1) * DAY_SECONDS },
      },
    ],
  });
  const after = (id: string, prefix: string) => ({
    id,
    enabled: true,
    conditions: { prefix },
    deleteObjectsTransition: {
      condition: { type: "Age", maxAge: BACKUP_DAYS * DAY_SECONDS },
    },
  });
  await api("PUT", `/r2/buckets/${bucket}/lifecycle`, {
    rules: [
      after("days-run-out", "db/"),
      after("gone-files-run-out", "gone/"),
      // R2's own default, which setting the rules would otherwise take away.
      {
        id: "abort-unfinished-uploads",
        enabled: true,
        conditions: { prefix: "" },
        abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: 7 * DAY_SECONDS } },
      },
    ],
  });
  log(`R2 ${bucket}: a day's backup is locked, and kept ${BACKUP_DAYS} days`);
}

/** Writes the ID of the Worker's own D1 database into the environment's section, keeping comments and formatting. */
export function withDatabaseId(configText: string, environment: string, databaseId: string) {
  const databases = databasesOf(configText, environment);
  const own = databases.findIndex((db) => db.binding !== BORROWED);
  return withIdAt(configText, environment, Math.max(own, 0), databaseId);
}

/** Writes the IDs of the databases beside its own, by binding. */
export function withMoreIds(configText: string, environment: string, ids: Record<string, string>) {
  let text = configText;
  for (const [binding, id] of Object.entries(ids)) {
    const index = databasesOf(configText, environment).findIndex((db) => db.binding === binding);
    if (index < 0) throw new Error(`No D1 binding ${binding}`);
    text = withIdAt(text, environment, index, id);
  }
  return text;
}

const databasesOf = (configText: string, environment: string) =>
  (parse(configText) as { env?: Record<string, EnvConfig> }).env?.[environment]?.d1_databases ?? [];

function withIdAt(configText: string, environment: string, index: number, id: string) {
  const path = ["env", environment, "d1_databases", index, "database_id"];
  return applyEdits(configText, modify(configText, path, id, {}));
}

/** Writes KV namespace IDs into the environment's section, by binding. */
export function withKvIds(configText: string, environment: string, ids: Record<string, string>) {
  const config = parse(configText) as { env?: Record<string, EnvConfig> };
  const namespaces = config.env?.[environment]?.kv_namespaces ?? [];
  let text = configText;
  namespaces.forEach((namespace, index) => {
    const id = ids[namespace.binding];
    if (!id) throw new Error(`No KV namespace ID for ${namespace.binding}`);
    text = applyEdits(
      text,
      modify(text, ["env", environment, "kv_namespaces", index, "id"], id, {}),
    );
  });
  return text;
}

type Borrowed = { name: string; class_name: string; script_name?: string };
const classesOf = (configText: string, environment: string): Borrowed[] =>
  (
    parse(configText) as {
      env?: Record<string, { durable_objects?: { bindings?: Borrowed[] } }>;
    }
  ).env?.[environment]?.durable_objects?.bindings ?? [];

/** The other Workers whose Durable Object classes this one is bound to (the keeper to the API's stores). */
export function borrowedClasses(configText: string, environment: string): string[] {
  return [
    ...new Set(
      classesOf(configText, environment)
        .map((binding) => binding.script_name)
        .filter((script): script is string => script !== undefined),
    ),
  ];
}

/**
 * Leaves out the bindings to a class of a Worker that was never deployed (decision 1156). The
 * keeper is deployed before the API, and is bound to the API's class of members' stores: in an
 * environment that is being made, that Worker is not there yet and the deploy would be refused.
 * No library is in a store then either, and the next deploy puts the binding in.
 */
export async function withoutMissingClasses(
  api: Api,
  configText: string,
  environment: string,
  log: Log,
): Promise<string> {
  const missing = new Set<string>();
  for (const script of borrowedClasses(configText, environment)) {
    const live = await api("GET", `/workers/scripts/${script}/settings`);
    if (live.status === 404) missing.add(script);
    else if (live.status !== 200) throw new Error(`Cannot read ${script} (${live.status})`);
  }
  if (!missing.size) return configText;
  const kept = classesOf(configText, environment).filter(
    (binding) => !binding.script_name || !missing.has(binding.script_name),
  );
  for (const script of missing)
    log(`${script} is not deployed yet: its classes are bound from the next deploy on`);
  const path = ["env", environment, "durable_objects"];
  return applyEdits(
    configText,
    modify(
      configText,
      kept.length ? [...path, "bindings"] : path,
      kept.length ? kept : undefined,
      {},
    ),
  );
}

/**
 * The D1 database the live Worker is bound to, for a job that writes to the database the app
 * uses now (the first invite) and must not create or copy anything.
 */
export async function liveDatabase(api: Api, worker: string): Promise<string> {
  const live = await api("GET", `/workers/scripts/${worker}/settings`);
  const bindings =
    live.status === 200
      ? ((live.result as { bindings?: { type: string; id?: string; database_id?: string }[] })
          .bindings ?? [])
      : [];
  const d1 = bindings.find((b) => b.type === "d1");
  const id = d1?.id ?? d1?.database_id;
  if (!id) throw new Error(`${worker} is not deployed with a D1 database yet`);
  return id;
}

async function main() {
  const args = process.argv.slice(2);
  // --live: only write the database the live Worker uses; create, copy and delete nothing.
  const lookup = args.includes("--live");
  const [environment, configPath = "apps/api/wrangler.jsonc"] = args.filter((a) => a !== "--live");
  if (environment !== "staging" && environment !== "production") {
    throw new Error("Usage: node scripts/provision.ts <staging|production> [wrangler.jsonc]");
  }
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId)
    throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required");

  const configText = readFileSync(configPath, "utf8");
  const resources = resourcesFor(configText, environment);
  if (lookup) {
    if (!resources.worker) throw new Error(`No Worker name for ${environment}`);
    const id = await liveDatabase(cloudflareApi(token, accountId), resources.worker);
    writeFileSync(configPath, withDatabaseId(configText, environment, id));
    console.log(`Wrote ${resources.worker}'s live database ID into ${configPath}`);
    return;
  }
  const api = cloudflareApi(token, accountId);
  // Before anything is created.
  await keepWhatIsLive(api, configText, environment);
  const { databaseId, moreIds, kvIds, moved } = await provision(api, resources, console.log);
  const withDatabase = databaseId
    ? withDatabaseId(configText, environment, databaseId)
    : configText;
  const withDatabases = withMoreIds(withDatabase, environment, moreIds ?? {});
  const withIds = withKvIds(withDatabases, environment, kvIds);
  writeFileSync(configPath, await withoutMissingClasses(api, withIds, environment, console.log));
  if (moved) writeFileSync(MOVE_CHECK, JSON.stringify(moved));
  console.log(`Wrote resource IDs for ${environment} into ${configPath}`);
}

if (import.meta.main) {
  await main();
}
