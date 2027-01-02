/**
 * The names a deploy lives by (decision 1537). A Worker's name decides its Durable Objects, and a
 * database, a bucket or an index that is not there is made, empty. So one word changed in a
 * `wrangler.jsonc` would open an empty library to every member while the real one sits under the
 * old name. Each name is written here a second time: whoever changes one on purpose changes it here
 * as well, with the decision beside it, and says in `scripts/provision.ts` or
 * `scripts/move-database.ts` what becomes of what the old one holds.
 */
import { readdirSync, readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";

const APPS = new URL("../apps/", import.meta.url);
const ENVIRONMENTS = ["staging", "production"] as const;

/** The same in both environments but for the environment's name, written `<env>`. */
const NAMES: Record<string, string[]> = {
  admin: ["worker library-admin-<env>"],
  api: [
    "worker library-api-<env>",
    "d1 DB library-<env>-weur",
    "r2 SNAPSHOTS library-<env>-snapshots",
    "vectorize VECTORS library-<env>-items",
    "queue INGEST library-<env>-ingest",
    "queue SLOW library-<env>-slow",
    "consumer library-<env>-ingest, then library-<env>-dead",
    "consumer library-<env>-slow, then library-<env>-dead",
    "consumer library-<env>-dead",
    "object LIBRARIAN Librarian",
    "object MEMBER_STORE MemberStore",
    "class v1 Librarian",
    "class v2 MemberStore",
  ],
  bench: [
    "worker library-bench-<env>",
    "d1 DB library-bench-<env>",
    "r2 MEDIA library-bench-<env>-media",
    "workflow RUNS library-bench-run-<env> BenchRun",
  ],
  feeds: ["worker library-feeds-<env>", "d1 DB library-feeds-<env>"],
  keeper: [
    "worker library-keeper-<env>",
    "d1 KEEPER library-keeper-<env>",
    "d1 TRIAL library-trial-<env>",
    "d1 LIBRARY_DB library-<env>-weur",
    "r2 FILES library-<env>-snapshots",
    "r2 BACKUPS library-<env>-backups",
    "object MEMBER_STORE MemberStore of library-api-<env>",
    "workflow BACKUP library-backup-<env> BackupRun",
    "workflow RESTORE library-restore-<env> RestoreRun",
  ],
  mcp: ["worker library-mcp-<env>", "kv OAUTH_KV"],
  shared: [
    "worker library-shared-<env>",
    "d1 DB library-shared-<env>",
    "r2 WORK library-<env>-shared",
  ],
  site: ["worker library-site-<env>"],
  web: ["worker library-web-<env>"],
};

/** What an environment has and a developer's machine has not, or the other way round, and why. */
const ONLY: Record<string, string> = {
  "keeper durable_objects MEMBER_STORE": "no library is in a store there (decision 1156)",
};

interface Settings {
  name?: string;
  preview_urls?: boolean;
  workers_dev?: boolean;
  d1_databases?: { binding: string; database_name: string }[];
  r2_buckets?: { binding: string; bucket_name: string }[];
  vectorize?: { binding: string; index_name: string }[];
  kv_namespaces?: { binding: string }[];
  queues?: {
    producers?: { binding: string; queue: string }[];
    consumers?: { queue: string; dead_letter_queue?: string }[];
  };
  durable_objects?: { bindings?: { name: string; class_name: string; script_name?: string }[] };
  workflows?: { binding: string; name: string; class_name: string }[];
  migrations?: ({ tag: string; new_sqlite_classes?: string[] } & Record<string, unknown>)[];
}
type Config = Settings & { env: Record<(typeof ENVIRONMENTS)[number], Settings> };

const configs = readdirSync(APPS).flatMap((app) => {
  try {
    const text = readFileSync(new URL(`${app}/wrangler.jsonc`, APPS), "utf8");
    return [{ app, config: parse(text) as Config }];
  } catch {
    return [];
  }
});

/** Every name of an environment, a line each. */
function namesOf(config: Config, environment: (typeof ENVIRONMENTS)[number]): string[] {
  const env = config.env[environment];
  const lines = [
    `worker ${env.name}`,
    ...(env.d1_databases ?? []).map((d) => `d1 ${d.binding} ${d.database_name}`),
    ...(env.r2_buckets ?? []).map((b) => `r2 ${b.binding} ${b.bucket_name}`),
    ...(env.vectorize ?? []).map((v) => `vectorize ${v.binding} ${v.index_name}`),
    ...(env.kv_namespaces ?? []).map((n) => `kv ${n.binding}`),
    ...(env.queues?.producers ?? []).map((q) => `queue ${q.binding} ${q.queue}`),
    ...(env.queues?.consumers ?? []).map(
      (q) => `consumer ${q.queue}${q.dead_letter_queue ? `, then ${q.dead_letter_queue}` : ""}`,
    ),
    ...(env.durable_objects?.bindings ?? []).map(
      (o) => `object ${o.name} ${o.class_name}${o.script_name ? ` of ${o.script_name}` : ""}`,
    ),
    ...(env.workflows ?? []).map((w) => `workflow ${w.binding} ${w.name} ${w.class_name}`),
    // An environment's own list would take the place of the one on top.
    ...(env.migrations ?? config.migrations ?? []).map(
      ({ tag, new_sqlite_classes = [], ...rest }) =>
        `class ${tag} ${new_sqlite_classes.join(", ")}${Object.keys(rest).join(", ")}`,
    ),
  ];
  return lines.map((line) =>
    line.replace(/\b(staging|production)\b/g, (word) => (word === environment ? "<env>" : word)),
  );
}

/** Every binding of a place, by its kind and its name in the code. */
function bindingsOf(settings: Settings): string[] {
  const found: string[] = [];
  const look = (kind: string, value: unknown) => {
    if (Array.isArray(value)) for (const one of value) look(kind, one);
    else if (value && typeof value === "object") {
      const { binding, name, bindings, producers } = value as Record<string, unknown>;
      const own = binding ?? (/^(durable_objects|ratelimits|send_email)$/.test(kind) ? name : null);
      if (own) found.push(`${kind} ${own}`);
      look(kind, bindings);
      look(kind, producers);
    }
  };
  for (const [kind, value] of Object.entries(settings))
    if (!["env", "vars", "assets", "observability", "build"].includes(kind)) look(kind, value);
  return found.sort();
}

describe("the Workers' configurations", () => {
  it("name what they named before", () => {
    expect(configs.map(({ app }) => app).sort()).toEqual(Object.keys(NAMES));
    for (const { app, config } of configs)
      for (const environment of ENVIRONMENTS)
        expect(namesOf(config, environment).sort(), `${app} (${environment})`).toEqual(
          [...(NAMES[app] as string[])].sort(),
        );
  });

  it("only ever add a class: to rename, move or delete one takes every object with it", () => {
    for (const { app, config } of configs)
      for (const settings of [config, ...Object.values(config.env)])
        for (const { tag, ...changes } of settings.migrations ?? [])
          expect(Object.keys(changes), `${app} ${tag}`).toEqual(["new_sqlite_classes"]);
  });

  it("bind in each environment what the tests run with", () => {
    for (const { app, config } of configs)
      for (const environment of ENVIRONMENTS) {
        const meant = (binding: string) => !(`${app} ${binding}` in ONLY);
        expect(
          bindingsOf(config.env[environment]).filter(meant),
          `${app} (${environment})`,
        ).toEqual(bindingsOf(config).filter(meant));
      }
  });

  it("put no version at an address of its own", () => {
    for (const { app, config } of configs)
      for (const environment of ENVIRONMENTS) {
        const { preview_urls, workers_dev } = config.env[environment];
        expect({ preview_urls, workers_dev }, `${app} (${environment})`).toEqual({
          preview_urls: false,
          workers_dev: false,
        });
      }
  });
});
