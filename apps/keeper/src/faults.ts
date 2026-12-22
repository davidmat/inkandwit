/**
 * Counting the errors nobody caught (docs/admin-portal.md, "Health"). Every other Worker sends the
 * keeper what each of its runs came to, as Tail Workers get it. That holds addresses, headers and
 * the words of errors, and a word of an error can be a word of a library. So what is kept is built
 * from the program's own names and from nothing else, and everything that does not look like one
 * is left out.
 */
const HOUR_MS = 3600_000;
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
 * A path as its route. Ids have digits or capitals in them and no route of the app carries a
 * library's words (decision 849), so what is no plain lowercase word is a value.
 */
export function routeOf(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean).slice(0, 6);
    return `/${parts.map((part) => (/^[a-z][a-z-]{1,23}$/.test(part) ? part : ":value")).join("/")}`;
  } catch {
    return "/:value";
  }
}

function placeOf(event: TraceItem["event"]): string {
  if (!event) return "start";
  if ("request" in event) {
    const { method, url } = event.request;
    return `${/^[A-Z]{3,7}$/.test(method) ? method : "?"} ${routeOf(url)}`;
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

export async function countFaults(db: D1Database, faults: Fault[]): Promise<void> {
  if (!faults.length) return;
  const same = new Map<string, Fault & { count: number; first: number }>();
  for (const fault of faults) {
    const hour = Math.floor(fault.at / HOUR_MS);
    const key = JSON.stringify([fault.worker, fault.place, fault.kind, fault.frame, hour]);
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
          `INSERT INTO faults (worker, place, kind, frame, hour, count, first_at, last_at, release)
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
          Math.floor(f.at / HOUR_MS) * HOUR_MS,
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
    .prepare("DELETE FROM faults WHERE hour < ?")
    .bind(now - FAULT_DAYS * 24 * HOUR_MS)
    .run();
}
