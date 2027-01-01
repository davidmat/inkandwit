/** What the routes of every area share: asking the service, answering with a page, and reading a form. */
import { type Answer, isRefused } from "@library/schema";
import type { Context } from "hono";
import type { JSX } from "hono/jsx/jsx-runtime";
import { type PortalEnv, SignedOut } from "./auth";
import { type Chrome, Layout, type Section } from "./layout";

/** What the service answered, unless it refused the session. */
export function need<T>(answer: Answer<T>): T {
  if (isRefused(answer)) throw new SignedOut();
  return answer;
}

/** A page of the portal, in its frame. */
export function page(
  c: Context<PortalEnv>,
  title: string,
  current: Section,
  body: JSX.Element,
  options: { status?: 200 | 400 | 404 | 409 | 503; refresh?: number } = {},
) {
  const chrome: Chrome = {
    environment: c.env.ENVIRONMENT,
    admin: c.var.admin,
    webOrigin: c.env.WEB_ORIGIN,
    benchOrigin: c.env.BENCH_ORIGIN,
    current,
  };
  return c.html(
    <Layout
      title={title}
      chrome={chrome}
      {...(options.refresh ? { refresh: options.refresh } : {})}
    >
      {body}
    </Layout>,
    options.status ?? 200,
  );
}

/** A number box's value. An empty box is no number: `Number("")` would read it as zero. */
export const amount = (value: unknown): number =>
  typeof value === "string" && value.trim() ? Number(value) : Number.NaN;

/** Where a page of accounts begins: a whole number that is not negative, and otherwise the start. */
export const start = (value: unknown): number => {
  const from = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(from) ? from : 0;
};
