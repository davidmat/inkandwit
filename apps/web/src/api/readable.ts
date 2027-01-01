/**
 * An answer that cannot be read (decision 1643). Every answer is checked against the contract's
 * schemas. A page opened before a deploy checks with the old ones, and a copy kept on the device
 * can be older than the app, so a check can fail though nothing is broken. What the check says is
 * a list of issues as JSON: it is counted by the names of the call and the field, and the member
 * reads a sentence.
 */
import { ApiError } from "@library/api-client";
import { KEPT_TOO_OLD, TOO_OLD } from "../failures";
import { answeredFromKept } from "../kept";
import { reportUnparsed } from "../report";

/** A failed check, known by its name, since a second copy of the library would be another class. */
function issuesOf(error: unknown): { path: PropertyKey[] }[] | null {
  const { name, issues } = (error ?? {}) as { name?: unknown; issues?: unknown };
  return /^\$?ZodError$/.test(String(name)) && Array.isArray(issues) ? issues : null;
}

function said(call: string, error: unknown): unknown {
  const issues = issuesOf(error);
  if (!issues) return error;
  // A copy from before an update is nobody's fault, and a fresh one comes with the network.
  if (navigator.onLine === false || answeredFromKept()) return new ApiError(503, KEPT_TOO_OLD);
  reportUnparsed(call, issues[0]?.path ?? []);
  return new ApiError(500, TOO_OLD);
}

/**
 * The calls, each failing with a sentence when its answer cannot be read. It stands around all of
 * them, so that a new call is covered without a word of its own.
 */
export function readable<T extends object>(calls: T): T {
  const out: Record<string, unknown> = {};
  for (const [name, call] of Object.entries(calls)) {
    if (typeof call !== "function") {
      out[name] = call;
      continue;
    }
    out[name] = (...args: unknown[]) => {
      const answer: unknown = call.apply(calls, args);
      if (!(answer instanceof Promise)) return answer;
      return answer.catch((error: unknown) => {
        throw said(name, error);
      });
    };
  }
  return out as T;
}

/** What a schema of the contract is here. */
interface Checked<T> {
  parse(data: unknown): T;
  safeParse(
    data: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[] }[] } };
}

/**
 * A list read a row at a time: a row that cannot be read is left out and counted, and the others
 * are shown. When no row can be read the check fails as a whole, since an empty list would say
 * that there is nothing.
 */
export function readRows<T>(schema: Checked<T>, rows: string, call: string, data: unknown): T {
  const whole = schema.safeParse(data);
  if (whole.success) return whole.data;
  const bad = new Set(
    whole.error.issues
      .filter(({ path }) => path[0] === rows && typeof path[1] === "number")
      .map(({ path }) => path[1]),
  );
  const all = (data as Record<string, unknown> | null)?.[rows];
  if (!Array.isArray(all) || bad.size === 0 || bad.size >= all.length) throw whole.error;
  const read = schema.parse({
    ...(data as object),
    [rows]: all.filter((_, index) => !bad.has(index)),
  });
  reportUnparsed(call, whole.error.issues[0]?.path ?? []);
  return read;
}
