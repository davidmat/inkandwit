/**
 * What a Worker writes in its log (decision 1271). Cloudflare keeps a log line for seven days, but
 * an error it groups under Issues keeps its title for longer, so an error's words are cleaned
 * before they are written: what can name a member's page is replaced, and what is left still says
 * what went wrong. An error nobody caught is written by the runtime itself and does not pass here.
 */

/** An address with its scheme, as an error text can carry one. */
export const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)\]]+/gi;
const SITE = /(?<![\w.@-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?![\w-])/gi;
/** A file of the program's own, which is no site: none of these endings is a domain. */
const FILE = /\.(?:[cm]?js|tsx?|jsonc?|sql|css|html)$/i;
const QUOTED = /"[^"]{3,}"|“[^”]{3,}”|'[^']{3,}'|`[^`]{3,}`/g;

/** An error text without the addresses, site names and quoted words it can carry (decision 763). */
export function withoutLibraryWords(text: string): string {
  return text
    .replace(ADDRESS, "[address]")
    .replace(QUOTED, "[text]")
    .replace(SITE, (name) => (FILE.test(name) ? name : "[site]"));
}

/**
 * An event of the program's own, named as OpenTelemetry names one. The keeper counts those it
 * knows (`apps/keeper/src/faults.ts`). Every field is a name the program gave, never a text.
 */
export interface LogEvent {
  message: string;
  "event.name":
    | "stage.failed"
    | "run.failed"
    | "answer.timing"
    | "search.meaning"
    | "web.error"
    | "app.error"
    | "store.failed"
    | "store.asleep";
  [field: string]: string;
}
const isEvent = (value: object): value is LogEvent => "event.name" in value;

export const logEvent = (event: LogEvent) => console.error(event);

/** Every kind of run an agent role makes (`apps/api/src/agent/`). */
export const RUN_KINDS = [
  "insights",
  "periodicals",
  "discover",
  "references",
  "chat",
  "pitches",
  "grounding",
  "draft",
  "compile",
  "upkeep",
  "comment",
] as const;

/**
 * Why a run ended without an answer through a fault of ours (decision 1810), in the words of the
 * agent runtime: the model's provider failed, no model is set up under that name, or the host
 * stopped again and again, or the run ended well and said nothing where an answer was due. A run that used up its turns, or that was stopped, is none of these.
 */
export const RUN_FAULTS = [
  "model_error",
  "no_model",
  "interrupted",
  "restart_limit",
  "faulted",
  "no_answer",
] as const;
export type RunFault = (typeof RUN_FAULTS)[number];
export const isRunFault = (reason: unknown): reason is RunFault =>
  (RUN_FAULTS as readonly unknown[]).includes(reason);

/** The same error with a cleaned message. Its cause and what was hung on it are left out. */
function cleanError(error: Error): Error {
  const message = withoutLibraryWords(error.message);
  const clean = new Error(message);
  clean.name = error.name;
  const stack = error.stack ?? "";
  const from = error.message ? stack.indexOf(error.message) : -1;
  // Where the message is not found whole there is no telling where it ends: only the name stays.
  const lines =
    from >= 0
      ? stack.slice(from + error.message.length)
      : error.message
        ? ""
        : stack.slice(Math.max(0, stack.indexOf("\n    at ")));
  clean.stack = `${error.name}: ${message}${lines}`;
  return clean;
}

/** One thing handed to the log, cleaned. */
export function clean(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return withoutLibraryWords(value);
  if (value instanceof Error) return cleanError(value);
  if (typeof value !== "object" || value === null || (depth === 0 && isEvent(value))) return value;
  if (depth === 4) return "[more]";
  if (Array.isArray(value)) return value.map((one) => clean(one, depth + 1));
  if (value instanceof Date) return value;
  // Anything but a plain object is written as its own words: taken apart, a URL or a Map is empty.
  const kind = Object.getPrototypeOf(value);
  if (kind !== Object.prototype && kind !== null) return withoutLibraryWords(String(value));
  return Object.fromEntries(
    Object.entries(value).map(([key, one]) => [key, clean(one, depth + 1)]),
  );
}

/** Cleans all that this Worker writes from now on. Called once, by the Worker's main module. */
export function cleanLogs(
  target: Pick<Console, "debug" | "error" | "info" | "log" | "warn"> = console,
) {
  for (const level of ["debug", "error", "info", "log", "warn"] as const) {
    const write = target[level].bind(target);
    target[level] = (...words: unknown[]) => write(...words.map((word) => clean(word)));
  }
}
