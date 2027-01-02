/**
 * What every read of the API and every step of the schedule costs the database (issue #438): the
 * load rig calls them with a database that counts (`counting.ts`), as one member whose library
 * holds one of everything (`seed` of the isolation test) and a bulk of items beside it.
 */
import { JOB_NAMES } from "@library/schema";
import { CONTRACT } from "@library/schema/contract";
import { runJob } from "../../src/jobs";
import { hearStatements } from "../../src/store/database";
import { IN_STORE } from "../../src/store/door";
import { useStoreBindings } from "../../src/store/member-store";
import { call, settleBackground, testEnv } from "../helpers";
import { CANARY, type Library } from "../isolation-seed";
import { pathFor } from "../owned";
import { counting, type Tally } from "./counting";

/**
 * Reads the rig does not call: the hand-offs to another site and Google's return (they redirect),
 * a stream that stays open, the admin's pages (not a member's read), and what answers from the
 * build alone.
 */
const NOT_CALLED = new Set([
  "/health",
  "/openapi.json",
  "/assistant-sign-in",
  "/extension-sign-in",
  "/app-sign-in",
  "/bench-sign-in",
  "/admin-sign-in",
  "/auth/google/callback",
  "/chat/{id}/stream",
  "/push/key",
]);
/** The query a read needs to do its work. */
export const QUERIES: Record<string, string> = {
  "/search": "?q=library+harbour",
  "/changes": "?since=0",
  "/items": "?shelf=reading",
  "/entries": "?state=unread",
  "/sources": "?kind=feed",
  "/sources/export": "?kind=feed",
};
/** A second way of asking the same read, which costs something else; named with its query. */
const ALSO: Record<string, string> = {
  // A page found by its name: the word is in the measured member's library alone, so what is read
  // for it is what it answers. A word of everybody's is read in everybody's, as `/search` is (#556).
  // The far end of the same shelf (#877): along the same index, the other way.
  "/items": "?shelf=reading&order=oldest",
  "/pages": `?q=${CANARY}`,
};
/** What a read is asked with, and the name its cost goes under. */
const asked = (path: string): [query: string, name: string][] => [
  [QUERIES[path] ?? "", `GET ${path}`],
  ...(ALSO[path] ? [[ALSO[path], `GET ${path}${ALSO[path]}`] as [string, string]] : []),
];
/** Reads of a file the seeded item does not have: "not found" is their answer, after a look. */
export const NO_FILE = new Set([
  "GET /items/{id}/file",
  "GET /items/{id}/assets/{name}",
  "GET /items/{id}/layout",
  "GET /highlights/{id}/media",
]);

export interface Cost extends Tally {
  name: string;
  status: number | string;
  /** The whole call by the clock, with the Worker's own work. */
  ms: number;
}

/** Every `GET` of the contract a member can call, as the member. */
export async function measureReads(
  member: { cookie: string },
  library: Library,
  each?: (read: string, sql: string, rowsRead: number) => void,
): Promise<Cost[]> {
  let read = "";
  const counted = counting(testEnv.DB, each && ((sql, rowsRead) => each(read, sql, rowsRead)));
  const environment = { ...testEnv, DB: counted.db };
  const costs: Cost[] = [];
  for (const o of CONTRACT) {
    if (o.method !== "get" || NOT_CALLED.has(o.path)) continue;
    const path = pathFor(o, library);
    if (!path) throw new Error(`${o.path}: no line in OWNED`);
    for (const [query, name] of asked(o.path)) {
      counted.take();
      read = name;
      const from = performance.now();
      const response = await call(`${path}${query}`, { cookie: member.cookie }, environment);
      await response.arrayBuffer();
      const ms = performance.now() - from;
      await settleBackground();
      costs.push({ name, status: response.status, ms, ...counted.take() });
    }
  }
  return costs;
}

/** What a read answered by a member's store cost there, and what it asked of the database. */
export interface StoreCost extends Cost {
  /** Rows the database read beside the store: the session, and what is asked of the register. */
  beside: number;
}

/**
 * Every `GET` the store answers (`IN_STORE`), as a member whose library is their own. The
 * statements are heard inside the store (`hearStatements`), since they run in its object, and
 * the database is counted beside it.
 */
export async function measureStoreReads(
  member: { cookie: string },
  library: Library,
  each?: (read: string, sql: string, rowsRead: number) => void,
): Promise<StoreCost[]> {
  const counted = counting(testEnv.DB);
  const environment = { ...testEnv, DB: counted.db };
  const costs: StoreCost[] = [];
  // A store's own bindings cannot be reached where tests run, and its register is counted too.
  useStoreBindings(() => ({
    AI: testEnv.AI,
    VECTORS: testEnv.VECTORS,
    INGEST: testEnv.INGEST,
    DB: counted.db,
  }));
  try {
    for (const o of CONTRACT) {
      const route = `GET ${o.path.replace(/\{(\w+)\}/g, ":$1")}`;
      if (o.method !== "get" || !IN_STORE.includes(route as never)) continue;
      // An answer's stream is read while it is written, which this rig does not wait for.
      if (NOT_CALLED.has(o.path)) continue;
      const path = pathFor(o, library);
      if (!path) throw new Error(`${o.path}: no line in OWNED`);
      for (const [query, name] of asked(o.path)) {
        const tally = { statements: 0, rowsRead: 0, rowsWritten: 0, sqlMs: 0 };
        hearStatements((sql, rowsRead, rowsWritten, ms) => {
          each?.(name, sql, rowsRead);
          tally.statements++;
          tally.rowsRead += rowsRead;
          tally.rowsWritten += rowsWritten;
          tally.sqlMs += ms;
        });
        counted.take();
        const from = performance.now();
        const response = await call(`${path}${query}`, { cookie: member.cookie }, environment);
        await response.arrayBuffer();
        const ms = performance.now() - from;
        await settleBackground();
        costs.push({
          name,
          status: response.status,
          ms,
          ...tally,
          beside: counted.take().rowsRead,
        });
      }
    }
  } finally {
    hearStatements(null);
    useStoreBindings(null);
  }
  return costs;
}

/**
 * Every step of the schedule, as a tick runs it: with whatever is due, which the rig keeps at
 * nothing. `db` is the database the steps run on, and `each` hears every statement.
 */
export async function measureSteps(
  db: D1Database = testEnv.DB,
  each?: (step: string, sql: string, rowsRead: number) => void,
): Promise<Cost[]> {
  let step = "";
  const counted = counting(db, each && ((sql, rowsRead) => each(step, sql, rowsRead)));
  const environment = { ...testEnv, DB: counted.db };
  const costs: Cost[] = [];
  for (const job of JOB_NAMES) {
    counted.take();
    step = `step ${job}`;
    const from = performance.now();
    let status: string = "ok";
    try {
      await runJob(environment, job, false);
    } catch (error) {
      status = `failed: ${error instanceof Error ? error.message.slice(0, 80) : "error"}`;
    }
    const ms = performance.now() - from;
    await settleBackground();
    costs.push({ name: `step ${job}`, status, ms, ...counted.take() });
  }
  return costs;
}

const WHOLE = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
/** The costs as a Markdown table, for `docs/scaling.md`. */
export function report(title: string, costs: Cost[]): string {
  const rows = [...costs]
    .sort((a, b) => b.rowsRead - a.rowsRead)
    .map(
      (cost) =>
        `| \`${cost.name}\` | ${WHOLE.format(cost.rowsRead)} | ${cost.statements} | ${WHOLE.format(cost.sqlMs)} | ${WHOLE.format(cost.ms)} | ${cost.status} |`,
    );
  return [
    `#### ${title}`,
    "",
    "| Call | Rows read | Statements | In the database, ms | In all, ms | Answer |",
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
