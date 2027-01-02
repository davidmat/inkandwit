import { botWall, isShortPage, visibleText } from "@library/extractor/server";
import {
  decodePage,
  FetchError,
  isPublicHost,
  publicFetch,
  readCapped,
} from "@library/schema/fetch";
import { USER_AGENT } from "@library/schema/robot";
import { pageKey, savedAddress, xPost } from "@library/schema/urls";
import { IntegrationOff } from "./integrations/gateway";
import { renderPage } from "./integrations/rendering";
import { StageSkipped, TryLater } from "./reasons";
import {
  browserMessage,
  type Came,
  fileName,
  goneMessage,
  isGone,
  NotAPage,
  passes,
  refusedMessage,
  retryAfter,
  SAVE_IT_YOURSELF,
  troubledMessage,
  unfetched,
  whatCame,
  withHead,
} from "./what-came";

/** A saved page is fetched within this long, body included. */
const PAGE_TIMEOUT_MS = 20_000;

/** A saved page's HTML is read up to this size. */
const MAX_PAGE_BYTES = 10 * 1024 * 1024;

/** Visible text shorter than this means a plain fetch probably got a script shell or a block page. */
export const MIN_FETCHED_TEXT = 500;

/** A page as it was read, and the address it was read at once every redirect was followed. */
export interface Page {
  html: string;
  address: string;
}

/** Whether a page's text is that of a page, and not of a script shell or a block page. */
export const saysEnough = (html: string) => visibleText(html).length >= MIN_FETCHED_TEXT;

/** Most pages that send the reader on by themselves are followed this often. */
const MAX_SENT_ON = 2;

/**
 * Where a page sends the reader by itself (`<meta http-equiv="refresh">`), as many shortened and
 * counted links do. Looked for in the page's start, and not where it is meant for a browser
 * without scripts. Null when it stays, or when it waits long enough to be read first.
 */
export function sentOn(html: string, address: string): string | null {
  const start = html.slice(0, 64 * 1024);
  const lower = start.toLowerCase();
  for (const { 0: tag, index } of start.matchAll(/<meta\b[^<>]{0,2000}>/gi)) {
    if (!/http-equiv\s*=\s*["']?refresh/i.test(tag)) continue;
    if (lower.lastIndexOf("<noscript", index) > lower.lastIndexOf("</noscript", index)) continue;
    const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const said = /^\s*(\d+)[\d.]*\s*[;,]\s*url\s*=\s*["']?([^"']+)/i.exec(
      (content?.[1] ?? content?.[2] ?? "").replaceAll("&amp;", "&"),
    );
    if (!said?.[2] || Number(said[1]) > 5) continue;
    try {
      const to = new URL(said[2].trim(), address);
      return to.href === new URL(address).href ? null : to.href;
    } catch {
      return null;
    }
  }
  return null;
}

/** Pages a site puts in front of its own: where somebody signs in, or agrees to its cookies. */
const DOOR_HOST = /^(?:log-?in|sign-?in|accounts?|auth|sso|idp|consent|guce)\./i;
const DOOR_PATH = /\/(?:wp-)?(?:log-?in|sign[-_]?in|sso|consent)(?:\.\w+)?\/?$/i;
const isDoor = ({ hostname, pathname }: URL) =>
  DOOR_HOST.test(hostname) || DOOR_PATH.test(pathname);

/** Whether an address led to a page where somebody signs in, and was none itself. */
function ledToDoor(from: string, to: URL): boolean {
  return isDoor(to) && !isDoor(new URL(from));
}

/** The address that answered, with the place on the page the link named, as a browser keeps it. */
function answeredAt(asked: string, answered: URL): string {
  const url = new URL(answered);
  if (!url.hash) url.hash = new URL(asked).hash;
  return url.href === new URL(asked).href ? asked : url.href;
}

/**
 * The address of the page behind a check that stands in front of it, which says where it leads
 * once it is passed: Google answers a server that asks for a YouTube page with a captcha at
 * `google.com/sorry/index?continue=<the page>` (#1273). A browser then gets the page itself, and
 * it is kept under its own address, never the check's. Asked only where the plain fetch got no
 * page; null when the address that answered names no page elsewhere.
 */
function pageBehind(asked: string, answered: string): string | null {
  const check = new URL(answered);
  if (check.href === new URL(asked).href) return null;
  for (const value of check.searchParams.values()) {
    if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) continue;
    const page = new URL(value);
    if (page.host !== check.host && isPublicHost(page.hostname)) return page.href;
  }
  return null;
}

/** What a query holds when it was made for one visitor, or for a while. */
const MADE_FOR_ONE =
  /^(?:x-(?:amz|goog)-.*|.*(?:token|signature|session|ticket|secret)(?:[-_]?id)?|sig|sid|jwt|auth|code|state|nonce|expires?|exp)$/i;

/**
 * The address an item is kept under once its page was read: the one a shortened, counted or moved
 * link ended at (decision 1871), or null to keep the one it was saved by. That one stays when the
 * other says less (a site that sends a page it no longer has to its front page) or was made for
 * our visit.
 */
export function movedTo(saved: string, address: string): string | null {
  if (pageKey(saved) === pageKey(address)) return null;
  const to = new URL(address);
  if (to.pathname === "/" && !to.search) return null;
  if (address.length > 2000 || to.username || to.password) return null;
  if ([...to.searchParams.keys()].some((name) => MADE_FOR_ONE.test(name))) return null;
  return savedAddress(address);
}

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
 * did not get the page either (decision 1510). The browser opens the address as it was saved, and
 * says nothing of where it ended: that is taken from the plain fetch (decision 1871).
 */
export async function fetchPage(
  env: Pick<Env, "BROWSER" | "DB">,
  url: string,
  fetchImpl = fetch,
  unrendered?: Unrendered,
): Promise<Page> {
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
  let address = url;
  /** Why the site gave our plain fetch no answer. */
  let unanswered: FetchError | null = null;
  try {
    for (let hop = 0; ; hop++) {
      const asked = address;
      const answer = await publicFetch(asked, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,*/*",
        },
        timeoutMs: PAGE_TIMEOUT_MS,
        fetch: fetchImpl,
      });
      address = answeredAt(asked, answer.url);
      plain = answer.response.status;
      wait = retryAfter(answer.response);
      // A post is read from X itself, and what stands in front of a page is not the page.
      const post = xPost(answer.url) !== null && xPost(new URL(url)) === null;
      if (post || ledToDoor(url, answer.url)) {
        await answer.response.body?.cancel().catch(() => {});
        if (post) throw new NotAPage({ kind: "post", address });
        throw new StageSkipped(refusedMessage(url));
      }
      const { head, response } = await withHead(answer.response);
      const came: Came = response.ok ? whatCame(response, head, answer.url.href) : { kind: "page" };
      if (came.kind === "file" || came.kind === "other")
        await response.body?.cancel().catch(() => {});
      if (came.kind === "other") throw new StageSkipped(came.says);
      if (came.kind === "file") throw new NotAPage({ ...came, address: asked });
      const text = decodePage(
        await readCapped(response, MAX_PAGE_BYTES),
        response.headers.get("content-type"),
      );
      if (came.kind === "text")
        throw new NotAPage({ ...came, text, name: fileName(response), address });
      wall = botWall(text);
      const on = response.ok && hop < MAX_SENT_ON && !saysEnough(text) && sentOn(text, address);
      if (on) {
        address = on;
        continue;
      }
      if (response.ok && !wall) html = text;
      else address = pageBehind(url, address) ?? address;
      break;
    }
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
    if (error instanceof FetchError) unanswered = error;
  }
  if (saysEnough(html)) return { html, address };
  /** The site's own status when a browser opened it, where that is a fault that passes. */
  let troubled = passes(plain);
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
      if (!renderedWall && !gone && !refused) return { html: rendered.html, address };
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
        return { html, address };
      }
    }
    troubled ||= rendered.html !== null;
    console.warn("a browser did not get a page", { status: rendered.status, site });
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
    if (!off) console.warn("no browser opened a page", (error as Error).message);
  }
  // Rendering failed, but the plain response had something: keep that.
  if (html) {
    if (!off) await unrendered?.("failed");
    return { html, address };
  }
  // A plain-fetch wall while rendering was rate limited, down or unreachable: an ordinary error,
  // so the queue tries again, and the last attempt's message still says what blocked the page.
  if (wall) throw new TryLater(blockedMessage(url, wall, "server"), wait);
  if (unanswered && !troubled) throw unfetched(url, unanswered);
  throw new TryLater(troubled ? troubledMessage(url) : browserMessage(url), wait);
}
