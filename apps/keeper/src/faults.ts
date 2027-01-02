/**
 * Counting the errors nobody caught (docs/admin-portal.md, "Health"). Every other Worker sends the
 * keeper what each of its runs came to, as Tail Workers get it. That holds addresses, headers and
 * the words of errors, and a word of an error can be a word of a library. So what is kept is built
 * from the program's own names and from nothing else, and everything that does not look like one
 * is left out.
 */
import { AppFault, ClientError } from "@library/schema";
import { isRunFault, RUN_KINDS } from "@library/schema/logs";
import { ROUTE_WORDS } from "./routes";

/** Errors that are alike are one row for every ten minutes. */
export const SLOT_MS = 600_000;
const DAY_MS = 24 * 3600_000;
/** Days a count is kept. */
export const FAULT_DAYS = 30;

export interface Fault {
  worker: string;
  place: string;
  kind: string;
  frame: string;
  at: number;
  release: string;
}

/** Endings that are nobody's fault: the visitor left, or all was well. */
const FINE = new Set(["ok", "canceled", "responseStreamDisconnected"]);

/** The class of an error, when it is a name a program would give one. */
const className = (name: string | undefined) =>
  name && /^[A-Z][A-Za-z0-9]{1,40}$/.test(name) ? name : "Error";

/**
 * Where an error came from: the first line of its stack that is the Worker's own. A stack begins
 * with the message, whose lines can look like a stack's, so the message is cut off first and a
 * line has to match in full.
 */
export function frameOf(message: string, stack: string | undefined): string {
  if (!stack) return "";
  const from = message ? stack.indexOf(message) : 0;
  // Without the message in it there is no telling where the message ends.
  if (from < 0) return "";
  for (const line of stack.slice(from + message.length).split("\n")) {
    const found = line.match(
      /^\s+at (?:async )?(?:new )?([A-Za-z_$#][\w$.#]{0,60}) \((?:file:\/\/\/)?([\w./-]{1,60}):(\d{1,7}):\d{1,7}\)$/,
    );
    if (found) return `${found[1]} (${found[2]}:${found[3]})`;
  }
  return "";
}

/**
 * A path as its route: the words the program's routes are made of, and everything else a value.
 * The shape of a word tells nothing, since a name or a title can be in the address someone tries.
 */
export function routeOf(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean).slice(0, 6);
    return `/${parts.map((part) => (ROUTE_WORDS.has(part) ? part : ":value")).join("/")}`;
  } catch {
    return "/:value";
  }
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

function placeOf(event: TraceItem["event"]): string {
  if (!event) return "start";
  if ("request" in event) {
    const { method, url } = event.request;
    return `${METHODS.has(method) ? method : "?"} ${routeOf(url)}`;
  }
  if ("rpcMethod" in event)
    return `rpc ${/^[A-Za-z_]\w{0,40}$/.test(event.rpcMethod) ? event.rpcMethod : ":value"}`;
  if ("queue" in event) return "queue";
  if ("cron" in event) return "cron";
  if ("scheduledTime" in event) return "alarm";
  return "other";
}

const status = (event: TraceItem["event"]) =>
  event && "response" in event ? (event.response?.status ?? 0) : 0;

const RUNS = new Set<string>(RUN_KINDS);
/** A part of a store's look, as `apps/api/src/store` names them. */
const PART = /^[a-z][a-z-]{0,30}$/;
const STAGES = new Set(["snapshot", "extract", "transcribe", "enrich", "connect", "visual"]);

/**
 * The events the API writes in its log for the keeper to count (`packages/schema/src/logs.ts`): a
 * stage of a save or a run of an agent role that failed through a fault of ours, a search without
 * its meaning half, a member's store whose look failed (by the part, never whose) or that stopped
 * looking, and what the web app and the iPhone app met.
 * Each field is checked again here, because what a browser or a phone sent is a stranger's word.
 */
function eventFaults(item: TraceItem, base: { at: number; release: string }): Fault[] {
  const faults: Fault[] = [];
  for (const { message } of item.logs) {
    const event = (Array.isArray(message) ? message[0] : message) as Record<string, unknown> | null;
    if (typeof event !== "object" || event === null) continue;
    const stage = event.stage;
    if (event["event.name"] === "stage.failed" && typeof stage === "string" && STAGES.has(stage))
      faults.push({ ...base, worker: "api", place: `stage ${stage}`, kind: "failed", frame: "" });
    const { run, reason } = event;
    if (event["event.name"] === "run.failed" && RUNS.has(run as string) && isRunFault(reason))
      faults.push({ ...base, worker: "api", place: `run ${run}`, kind: reason, frame: "" });
    // A search that had to do without its matches by meaning (decision 1851).
    const kind = event.kind;
    if (event["event.name"] === "search.meaning" && (kind === "failed" || kind === "slow"))
      faults.push({ ...base, worker: "api", place: "search by meaning", kind, frame: "" });
    const part = event.part;
    if (event["event.name"] === "store.failed" && typeof part === "string" && PART.test(part))
      faults.push({ ...base, worker: "api", place: `store ${part}`, kind: "failed", frame: "" });
    if (event["event.name"] === "store.asleep")
      faults.push({ ...base, worker: "api", place: "store look", kind: "asleep", frame: "" });
    if (event["event.name"] === "web.error") {
      const seen = ClientError.safeParse(event);
      // The build is in the file's name; the API's own release says nothing of the web app.
      if (seen.success) faults.push({ ...base, worker: "web", release: "", ...seen.data });
    }
    if (event["event.name"] === "app.error") {
      const seen = AppFault.safeParse(event);
      if (seen.success) {
        const { kind, place, frame, version, build } = seen.data;
        const release = `${version} (${build})`;
        // The version is part of where: a fault of one build is another row than that of the next.
        const where = [release, frame].filter(Boolean).join(" ");
        faults.push({ ...base, worker: "iphone", release, place, kind, frame: where });
      }
    }
  }
  return faults;
}

/** The faults in what a Worker's runs came to. */
export function faultsIn(items: TraceItem[], now: number): Fault[] {
  const faults: Fault[] = [];
  for (const item of items) {
    const worker = item.scriptName?.match(/^library-([a-z]+)(?:-(?:staging|production))?$/)?.[1];
    if (!worker) continue;
    const base = {
      worker,
      place: placeOf(item.event),
      at: item.eventTimestamp ?? now,
      release: item.scriptVersion?.id?.slice(0, 8) ?? "",
    };
    if (worker === "api") faults.push(...eventFaults(item, base));
    if (item.exceptions.length)
      for (const { name, message, stack } of item.exceptions)
        faults.push({ ...base, kind: className(name), frame: frameOf(message, stack) });
    else if (!FINE.has(item.outcome))
      faults.push({
        ...base,
        kind: /^[A-Za-z]{1,40}$/.test(item.outcome) ? item.outcome : "unknown",
        frame: "",
      });
    else if (status(item.event) === 500) {
      // The Worker caught it, wrote it in its log and answered that something went wrong.
      const logged = item.logs
        .filter((log) => log.level === "error")
        .flatMap((log) => log.errorInfo ?? [])
        .find((info) => info !== null);
      faults.push({
        ...base,
        kind: className(logged?.name),
        frame: logged ? frameOf(logged.message, logged.stack) : "",
      });
    }
  }
  return faults;
}

/** What is told by a browser or a phone, and not by a Worker of ours. */
const TOLD = ["web", "iphone"];
/** The most rows of each of those in one slot: a browser can send as many as it likes. */
export const WEB_ROWS = 20;

/** Beyond that many, one of them is counted in a row without its place. */
async function foldTold(db: D1Database, faults: Fault[], worker: string): Promise<Fault[]> {
  const first = faults.find((fault) => fault.worker === worker);
  if (!first) return faults;
  const slot = Math.floor(first.at / SLOT_MS) * SLOT_MS;
  const kept = await db
    .prepare("SELECT COUNT(*) AS n FROM faults WHERE worker = ? AND slot >= ?")
    .bind(worker, slot)
    .first<{ n: number }>();
  let room = WEB_ROWS - (kept?.n ?? 0);
  return faults.map((fault) =>
    fault.worker !== worker || room-- > 0
      ? fault
      : { ...fault, place: "other", kind: "Error", frame: "" },
  );
}

export async function countFaults(db: D1Database, found: Fault[]): Promise<void> {
  if (!found.length) return;
  let faults = found;
  for (const worker of TOLD) faults = await foldTold(db, faults, worker);
  const same = new Map<string, Fault & { count: number; first: number }>();
  for (const fault of faults) {
    const slot = Math.floor(fault.at / SLOT_MS);
    const key = JSON.stringify([fault.worker, fault.place, fault.kind, fault.frame, slot]);
    const known = same.get(key);
    if (!known) same.set(key, { ...fault, count: 1, first: fault.at });
    else {
      known.count++;
      known.first = Math.min(known.first, fault.at);
      if (fault.at >= known.at) Object.assign(known, { at: fault.at, release: fault.release });
    }
  }
  await db.batch(
    [...same.values()].map((f) =>
      db
        .prepare(
          `INSERT INTO faults (worker, place, kind, frame, slot, count, first_at, last_at, release)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO UPDATE SET count = count + excluded.count,
             first_at = MIN(first_at, excluded.first_at),
             release = CASE WHEN excluded.last_at >= last_at THEN excluded.release ELSE release END,
             last_at = MAX(last_at, excluded.last_at)`,
        )
        .bind(
          f.worker,
          f.place,
          f.kind,
          f.frame,
          Math.floor(f.at / SLOT_MS) * SLOT_MS,
          f.count,
          f.first,
          f.at,
          f.release,
        ),
    ),
  );
}

export async function forgetFaults(db: D1Database, now: number): Promise<void> {
  await db
    .prepare("DELETE FROM faults WHERE slot < ?")
    .bind(now - FAULT_DAYS * DAY_MS)
    .run();
}
