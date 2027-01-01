/** What the routes of every area share: asking the service, answering with a page, and reading a form. */
import { type Answer, type Failed, isRefused, type RefusalKind } from "@library/schema";
import type { Context } from "hono";
import type { JSX } from "hono/jsx/jsx-runtime";
import { library, type PortalEnv, SignedOut } from "./auth";
import { doneWords } from "./done";
import { type Chrome, Layout, type Section } from "./layout";

/** What the service answered, unless it refused the session. */
export function need<T>(answer: Answer<T>): T {
  if (isRefused(answer)) throw new SignedOut();
  return answer;
}

/** What a refusal is answered with, decided here alone. */
const STATUS = { missing: 404, refused: 400, taken: 409, away: 503 } as const satisfies Record<
  RefusalKind,
  number
>;
/** An API from before refusals said their kind gives none, and is answered as a refused form. */
export const statusOf = (failed: Failed) => STATUS[failed.kind] ?? STATUS.refused;
export type RefusedStatus = ReturnType<typeof statusOf>;

/**
 * What waits, for the menu: as the session's check counted it when the request came in, or, on a
 * page that answers a form, as it is after the change the form made.
 */
async function waiting(c: Context<PortalEnv>) {
  if (c.req.method !== "POST") return c.var.admin.waiting;
  const again = await library(c.env)
    .session(c.var.token)
    .catch(() => null);
  return (again ?? c.var.admin).waiting;
}

/**
 * Whether the browser says that the portal itself led here, as its redirect after a change does. A
 * link on another site, or an address somebody typed, could claim a change that was never made.
 */
function fromPortal(request: Request) {
  const from = request.headers.get("Sec-Fetch-Site");
  return !from || from === "same-origin";
}

/** A page of the portal, in its frame, with what the address says was just done. */
export async function page(
  c: Context<PortalEnv>,
  title: string,
  current: Section | null,
  body: JSX.Element,
  options: { status?: 200 | 500 | RefusedStatus; refresh?: string } = {},
) {
  const chrome: Chrome = {
    environment: c.env.ENVIRONMENT,
    admin: c.var.admin,
    waiting: await waiting(c),
    webOrigin: c.env.WEB_ORIGIN,
    benchOrigin: c.env.BENCH_ORIGIN,
    current,
  };
  const done =
    (options.status ?? 200) === 200 && fromPortal(c.req.raw)
      ? doneWords(c.req.query("done"), c.req.query("n"))
      : null;
  return c.html(
    <Layout
      title={title}
      chrome={chrome}
      done={done}
      {...(options.refresh ? { refresh: options.refresh } : {})}
    >
      {body}
    </Layout>,
    options.status ?? 200,
  );
}

/** What a form was sent with: its fields by name. A refused form is drawn with it again. */
export type Typed = Record<string, string>;
export async function typedIn(c: Context<PortalEnv>): Promise<Typed> {
  const fields = Object.entries(await c.req.parseBody());
  return Object.fromEntries(fields.filter((f): f is [string, string] => typeof f[1] === "string"));
}

/** A number box's value. An empty box is no number: `Number("")` would read it as zero. */
export const amount = (value: unknown): number =>
  typeof value === "string" && value.trim() ? Number(value) : Number.NaN;

/** Where a page of accounts begins: a whole number that is not negative, and otherwise the start. */
export const start = (value: unknown): number => {
  const from = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(from) ? from : 0;
};
