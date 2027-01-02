import { botWall, isShortPage } from "@library/extractor/server";
import {
  decodePage,
  FetchError,
  isPublicHost,
  publicFetch,
  readCapped,
} from "@library/schema/fetch";
import { USER_AGENT } from "@library/schema/robot";
import { IntegrationOff } from "./integrations/gateway";
import { renderPage } from "./integrations/rendering";
import { StageSkipped } from "./media";
import {
  type Came,
  fileName,
  goneMessage,
  isGone,
  NotAPage,
  passes,
  refusedMessage,
  retryAfter,
  SAVE_IT_YOURSELF,
  TryLater,
  whatCame,
  withHead,
} from "./what-came";

/** A saved page is fetched within this long, body included. */
const PAGE_TIMEOUT_MS = 20_000;

/** A saved page's HTML is read up to this size. */
const MAX_PAGE_BYTES = 10 * 1024 * 1024;

/** Visible text shorter than this means a plain fetch probably got a script shell or a block page. */
export const MIN_FETCHED_TEXT = 500;

/**
 * Told when a page needed a browser and was read without one, so what was got may be less than the
 * page: page rendering is switched off (`off`), the browser failed for a reason that passes
 * (`failed`), or the site gave the browser less than the plain fetch (`refused`).
 */
export type Unrendered = (why: "off" | "failed" | "refused") => Promise<void>;

/** What a blocked item says: who blocked it, and how the owner can still save it. */
export function blockedMessage(url: string, vendor: string, from: "client" | "server"): string {
  const site = new URL(url).hostname.replace(/^www\./, "");
  return from === "server"
    ? `${site} answered the Library's server with a bot check (${vendor}) instead of the page. ${SAVE_IT_YOURSELF}`
    : `The page was a bot check (${vendor}) when it was saved. Open it in the browser, pass the check, and save it again.`;
}

/**
 * Plain fetch first; Browser Rendering when the plain response is an error, nearly empty or a bot
 * wall. A wall from both is refused rather than saved as the item (decision 466). `unrendered` is
 * called with `off` when a browser was needed and page rendering is switched off, whether the page
 * is then kept as the plain fetch got it or fails, so it can be tried again once the switch is on
 * (decision 1031), and with `failed` when the plain fetch's short page is kept because a browser
 * did not get the page either (decision 1510).
 */
export async function fetchPage(
  env: Pick<Env, "BROWSER" | "DB">,
  url: string,
  fetchImpl = fetch,
  unrendered?: Unrendered,
): Promise<string> {
  // Browser Rendering runs outside this Worker's public-only fetch, so the host is checked first.
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new StageSkipped(`${url} is not a web address`);
  }
  if (!isPublicHost(host)) throw new StageSkipped(`${url} is not on a public host`);
  let html = "";
  // A bot wall's body is kept apart: it is never the page, but says who blocked it.
  let wall: string | null = null;
  /** What the site answered our plain fetch; 0 when it was not reached. */
  let plain = 0;
  let wait = 0;
  try {
    const answer = await publicFetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,*/*",
      },
      timeoutMs: PAGE_TIMEOUT_MS,
      fetch: fetchImpl,
    });
    plain = answer.response.status;
    wait = retryAfter(answer.response);
    const { head, response } = await withHead(answer.response);
    const came: Came = response.ok ? whatCame(response, head, answer.url.href) : { kind: "page" };
    if (came.kind === "file" || came.kind === "other")
      await response.body?.cancel().catch(() => {});
    if (came.kind === "other") throw new StageSkipped(came.says);
    if (came.kind === "file") throw new NotAPage(came);
    const text = decodePage(
      await readCapped(response, MAX_PAGE_BYTES),
      response.headers.get("content-type") ?? "",
    );
    if (came.kind === "text") throw new NotAPage({ ...came, text, name: fileName(response) });
    wall = botWall(text);
    if (response.ok && !wall) html = text;
  } catch (error) {
    if (error instanceof StageSkipped || error instanceof NotAPage) throw error;
    // A redirect to a private address or a non-web address, a redirect chain too long, or a page
    // over the size limit, is refused outright: Browser Rendering would fetch it again, follow the
    // same chain unchecked and read it with no limit. Only a host that cannot be reached, or a
    // timeout, falls through to Browser Rendering.
    if (error instanceof FetchError && error.failure === "host")
      throw new StageSkipped(`${url} redirects to an address that is not on a public host`);
    if (error instanceof FetchError && error.failure === "address")
      throw new StageSkipped(`${url} redirects to an address that is not a web page`);
    if (error instanceof FetchError && error.failure === "redirects")
      throw new StageSkipped(`${url} redirects too many times`);
    if (error instanceof FetchError && error.failure === "size")
      throw new StageSkipped(`${url} is larger than ${MAX_PAGE_BYTES / 1024 / 1024} MB`);
  }
  if (visibleTextLength(html) >= MIN_FETCHED_TEXT) return html;
  let renderError: string;
  let off = false;
  try {
    // Through the integrations gateway (decision 844), which throws while the admin has page
    // rendering switched off.
    const rendered = await renderPage(env, url);
    const site = rendered.site ?? 200;
    if (rendered.html) {
      const renderedWall = botWall(rendered.html);
      // The site told the browser what it told our plain fetch: whatever the page that says it
      // looks like, it is none to keep (#1079).
      const gone = isGone(site) && !html;
      // A short page under any other failure's status is the site's refusal, in whatever words
      // (decision 1380). A long one is kept: some sites answer a real page with such a status.
      const refused = site >= 400 && isShortPage(rendered.html);
      if (!renderedWall && !gone && !refused) return rendered.html;
      // A status that passes is asked again. For the rest trying again will not help.
      if (renderedWall || !passes(site)) {
        if (!html)
          throw new StageSkipped(
            renderedWall
              ? blockedMessage(url, renderedWall, "server")
              : gone
                ? goneMessage(url)
                : refusedMessage(url),
          );
        await unrendered?.("refused");
        return html;
      }
    }
    renderError = rendered.html
      ? `the site answered ${site}`
      : `Browser Rendering returned ${rendered.status}`;
    // Rendering answered and could not load the page (not a rate limit or an outage): after a
    // wall from the plain fetch, trying again would only meet the wall again.
    const transient = rendered.html !== null || rendered.status === 429 || rendered.status >= 500;
    if (!html && wall && !transient) throw new StageSkipped(blockedMessage(url, wall, "server"));
    if (!html && isGone(plain) && !transient) throw new StageSkipped(goneMessage(url));
  } catch (error) {
    if (error instanceof StageSkipped) throw error;
    off = error instanceof IntegrationOff;
    if (off) await unrendered?.("off");
    // Switched off, no browser will open the page however often the stage runs: a wall from the
    // plain fetch is final at once, as it is when rendering answered that it could not load the
    // page. The item never waits for the switch instead (decision 844): a save from the
    // extension, the way past a wall, replaces a failed item and leaves a waiting one alone
    // (decision 752).
    if (off && !html && wall) throw new StageSkipped(blockedMessage(url, wall, "server"));
    if (off && isGone(plain)) throw new StageSkipped(goneMessage(url));
    renderError = (error as Error).message;
  }
  // Rendering failed, but the plain response had something: keep that.
  if (html) {
    if (!off) await unrendered?.("failed");
    return html;
  }
  // A plain-fetch wall while rendering was rate limited, down or unreachable: an ordinary error,
  // so the queue tries again, and the last attempt's message still says what blocked the page.
  if (wall)
    throw new TryLater(
      `${blockedMessage(url, wall, "server")} (Browser Rendering: ${renderError})`,
      wait,
    );
  throw new TryLater(`could not fetch ${url}: ${renderError}`, wait);
}

export function visibleTextLength(html: string): number {
  return html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}
