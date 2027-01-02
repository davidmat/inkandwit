/**
 * Page rendering (the integrations gateway, decision 844): a page that a plain fetch got little
 * of is opened in a browser by Cloudflare's Browser Rendering, and what it shows is read. The
 * one place the `BROWSER` binding is called.
 */
import { withDeadline } from "@library/ai";
import type { IntegrationFailure } from "@library/schema";
import { through } from "./gateway";

export interface Rendered {
  /** The service's status: 200 for a page it opened, 429 when too much was asked of it. */
  status: number;
  /** What the page showed; null when the service could not open it. */
  html: string | null;
  /** The status the site itself answered the browser with; null when the service does not say. */
  site: number | null;
}

/**
 * Whether an answer is a failure of the service, and of what kind. Only its status says so: too
 * much was asked of it, the account was refused, or it is down. A page it could not open is the
 * page's doing (422 from Cloudflare: the page timed out, crashed or answered with an error), and
 * such pages are most of what is sent here: counted as failures, a few dead links in a row would
 * show a service that answers every call as failing.
 */
export function renderingFailure(status: number): IntegrationFailure | null {
  if (status === 429) return "limited";
  if (status === 401 || status === 403) return "refused";
  if (status >= 500) return "down";
  return null;
}

/**
 * Browser Rendering gives up on a page by itself, after a minute at most unless it is asked for
 * longer. This is for when it does not answer at all (decision 1515).
 */
export const RENDERING_DEADLINE_MS = 75_000;

/**
 * Opens a public page in a browser and reads what it shows. Throws `IntegrationOff` while the
 * admin has page rendering switched off, and whatever the binding throws when it cannot be
 * reached. The caller has checked that the address is on a public host: the browser runs outside
 * this Worker's public-only fetch.
 */
export function renderPage(env: Pick<Env, "BROWSER" | "DB">, url: string): Promise<Rendered> {
  return through(
    env.DB,
    "rendering",
    () =>
      withDeadline("page rendering", RENDERING_DEADLINE_MS, async () => {
        const rendered = await env.BROWSER.quickAction("content", {
          url,
          gotoOptions: { waitUntil: "networkidle2" },
        });
        const body = (await rendered.json()) as {
          success: boolean;
          result?: string;
          meta?: { status?: number };
        };
        const opened = rendered.ok && body.success && body.result;
        return {
          status: rendered.status,
          html: opened ? (body.result as string) : null,
          site: body.meta?.status ?? null,
        };
      }),
    { failed: (answer) => renderingFailure(answer.status) },
  );
}
