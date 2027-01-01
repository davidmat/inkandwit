/**
 * An entry's content for the reader (docs/periodicals-reader.md, "The full article"; decisions
 * 431-433): what the feed sent, as blocks, or the entry's page, extracted when it is first asked
 * for. The page is read with a plain fetch and the extractor's site, Defuddle and Readability
 * stages: no model and no Browser Rendering, so reading Feeds costs nothing. The feed's HTML
 * is never stored and never sent; the answer is always blocks.
 */
import { blockedText, blockWords, botWall, extract } from "@library/extractor/server";
import { contentText } from "@library/reader/text";
import {
  type Block,
  type ContentOrigin,
  type Enclosure,
  type EntryContent,
  type EntryContentQuery,
  inlineText,
  type SourceContent,
} from "@library/schema";
import { FetchError, type FetchFailure, publicFetch, readCapped } from "@library/schema/fetch";
import { capBlocks, textBlocks } from "./periodicals";
import { isClosed } from "./store/moving";
import { now } from "./util";

/** A page that could not be read is not fetched again for this long. */
export const PAGE_RETRY_MS = 3600_000;
const PAGE_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 5 * 1024 * 1024;
/** The feed connector's user agent: entry pages are read as the feed is. */
const USER_AGENT = "Mozilla/5.0 (compatible; LibraryBot/1.0; feed reader)";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

interface EntryRow {
  id: string;
  url: string;
  title: string | null;
  state: string;
  content_kind: "full" | "excerpt" | "none";
  content: string | null;
  summary: string | null;
  enclosures: string;
  setting: SourceContent;
  expires_at: number;
}

interface ContentRow {
  origin: ContentOrigin;
  blocks: string | null;
  words: number;
  error: string | null;
  created_at: number;
}

/** Which version an entry opens as, when the reader does not say (decision 432). */
const LESS_TO_READ = "The page has less to read than the feed sends";

export function firstOrigin(
  setting: SourceContent,
  kind: "full" | "excerpt" | "none",
): ContentOrigin {
  if (setting !== "auto") return setting;
  return kind === "full" ? "feed" : "page";
}

/**
 * The content of one of the owner's entries. "missing" when there is no such entry, "expired"
 * when its 30 days are over and its content went with it.
 */
export async function entryContent(
  db: D1Database,
  userId: string,
  entryId: string,
  query: EntryContentQuery,
  fetchImpl: Fetch = (input, init) => fetch(input, init),
): Promise<EntryContent | "missing" | "expired"> {
  const entry = await db
    .prepare(
      `SELECT e.id, e.url, e.title, e.state, e.content_kind, e.content, e.summary, e.enclosures,
         e.expires_at, s.content AS setting
       FROM entries e JOIN sources s ON s.id = e.source_id
       WHERE e.user_id = ? AND e.id = ? AND e.deleted_at IS NULL`,
    )
    .bind(userId, entryId)
    .first<EntryRow>();
  if (!entry) return "missing";
  // Past its 30 days, a saved or promoted entry has left Feeds too, and its content with it
  // (PR 157 review): it is not fetched again.
  if (entry.state === "expired" || entry.expires_at <= now()) return "expired";
  const { results } = await db
    .prepare(
      "SELECT origin, blocks, words, error, created_at FROM entry_contents WHERE entry_id = ? AND user_id = ?",
    )
    .bind(entryId, userId)
    .all<ContentRow>();
  const stored = new Map(results.map((r) => [r.origin, r]));
  const feedRow = stored.get("feed");
  // Entries stored before blocks were kept show their text as paragraphs.
  const feed = feedRow?.blocks
    ? { blocks: JSON.parse(feedRow.blocks) as Block[], words: feedRow.words }
    : fromText(entry.content ?? entry.summary);
  const want =
    query.origin === "auto" ? firstOrigin(entry.setting, entry.content_kind) : query.origin;
  const enclosures = JSON.parse(entry.enclosures) as Enclosure[];
  const answer = (
    origin: ContentOrigin,
    version: { blocks: Block[]; words: number },
    page: EntryContent["page"],
    pageError: string | null = null,
  ): EntryContent => ({
    entryId,
    origin,
    blocks: version.blocks,
    words: version.words,
    feed: feed.blocks.length > 0,
    page,
    pageError,
    enclosures,
  });

  // Chosen by the rule, the page must have at least as much to read as the feed; asked for by the
  // owner (the toggle, or the source's setting), any accepted extraction is shown. Either way an
  // accepted extraction is kept, so the toggle can show it (PR 157 review).
  const chosen = query.origin === "page" || entry.setting === "page";
  const serve = (page: { blocks: Block[]; words: number }) =>
    want !== "page"
      ? answer("feed", feed, "ready")
      : chosen || page.words >= feed.words
        ? answer("page", page, "ready")
        : answer("feed", feed, "ready", LESS_TO_READ);
  const pageRow = stored.get("page");
  const at = now();
  if (pageRow?.blocks)
    return serve({ blocks: JSON.parse(pageRow.blocks) as Block[], words: pageRow.words });
  const failedRecently = pageRow?.error && pageRow.created_at > at - PAGE_RETRY_MS;
  if (want === "feed") return answer("feed", feed, failedRecently ? "failed" : "possible");
  if (failedRecently)
    return answer("feed", feed, "failed", pageRow?.error ?? "The page could not be read");

  const read = await readPage(entry.url, entry.title, fetchImpl);
  // While the library is on its way into its store nothing of it changes: the page is shown, and
  // kept when it is next asked for.
  const keeps = !isClosed(db);
  if ("blocks" in read) {
    if (!keeps) return serve(read);
    await db
      .prepare(
        `INSERT INTO entry_contents (entry_id, user_id, origin, blocks, words, extractor, error, created_at)
         VALUES (?, ?, 'page', ?, ?, ?, NULL, ?)
         ON CONFLICT (entry_id, origin) DO UPDATE SET blocks = excluded.blocks, words = excluded.words,
           extractor = excluded.extractor, error = NULL, created_at = excluded.created_at`,
      )
      .bind(
        entryId,
        userId,
        JSON.stringify(read.blocks),
        read.words,
        JSON.stringify(read.extractor),
        at,
      )
      .run();
    return serve(read);
  }
  const reason = read.error;
  if (!keeps) return answer("feed", feed, "failed", reason);
  await db
    .prepare(
      `INSERT INTO entry_contents (entry_id, user_id, origin, blocks, words, error, created_at)
       VALUES (?, ?, 'page', NULL, 0, ?, ?)
       ON CONFLICT (entry_id, origin) DO UPDATE SET blocks = NULL, words = 0, error = excluded.error,
         created_at = excluded.created_at`,
    )
    .bind(entryId, userId, reason, at)
    .run();
  return answer("feed", feed, "failed", reason);
}

function fromText(text: string | null): { blocks: Block[]; words: number } {
  const blocks = textBlocks(text);
  return { blocks, words: blockWords(blocks) };
}

type PageRead =
  | { blocks: Block[]; words: number; extractor: { name: string; version: string } }
  | { error: string };

/** Fetches an entry's page and extracts its article, without a model. */
export async function readPage(
  url: string,
  title: string | null,
  fetchImpl: Fetch,
): Promise<PageRead> {
  let html: string;
  let address: string;
  try {
    ({ html, address } = await fetchPage(url, fetchImpl));
  } catch (error) {
    return { error: error instanceof PageError ? error.message : "The page could not be reached" };
  }
  // A block page some sites serve as if it were the page (decision 1380).
  if (botWall(html)) return { error: BLOCKED_PAGE };
  let extraction: Awaited<ReturnType<typeof extract>>;
  try {
    extraction = await extract({
      html,
      url: address,
      stages: ["site", "defuddle", "readability"],
    });
  } catch {
    return { error: "The page could not be read" };
  }
  if (blockedText(contentText(extraction.blocks))) return { error: BLOCKED_PAGE };
  const accepted = extraction.trace.some((t) => t.outcome === "accepted");
  if (!accepted || !extraction.blocks.length)
    return { error: "The page has no article the reader could find" };
  const blocks = capBlocks(withoutTitle(extraction.blocks, [title, extraction.title]));
  return { blocks, words: blockWords(blocks), extractor: extraction.extractor };
}

/**
 * The reader shows the entry's title above its content, so a first heading that is the entry's or
 * the page's title goes.
 */
function withoutTitle(blocks: Block[], titles: (string | null)[]): Block[] {
  const [first, ...rest] = blocks;
  if (first?.type !== "heading") return blocks;
  const same = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const heading = same(inlineText(first.content));
  return titles.some((t) => t && same(t) === heading) ? rest : blocks;
}

const BLOCKED_PAGE = "The site answered with a bot check instead of the page";

class PageError extends Error {}

/**
 * The page as text, by the feed check's rules: public hosts only at every redirect, 15 seconds,
 * 5 MB, and only HTML.
 */
async function fetchPage(
  url: string,
  fetchImpl: Fetch,
): Promise<{ html: string; address: string }> {
  try {
    const { response, url: target } = await publicFetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
      },
      timeoutMs: PAGE_TIMEOUT_MS,
      fetch: fetchImpl as typeof fetch,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new PageError(`The page answered ${response.status}`);
    }
    const type = response.headers.get("content-type") ?? "";
    if (type && !/html|xml/i.test(type)) {
      await response.body?.cancel().catch(() => {});
      throw new PageError("The address is not a web page");
    }
    const bytes = await readCapped(response, MAX_PAGE_BYTES);
    return { html: decode(bytes, type), address: target.href };
  } catch (error) {
    if (!(error instanceof FetchError)) throw error;
    throw new PageError(PAGE_FAILURES[error.failure]);
  }
}

const PAGE_FAILURES: Record<FetchFailure, string> = {
  address: "The page is not on the web",
  host: "The page is not on a public host",
  redirects: "The page redirects too often",
  timeout: "The page took too long to answer",
  unreachable: "The page could not be reached",
  size: "The page is too large",
};

/** Text in the charset the server or the page's `<meta>` names; UTF-8 otherwise. */
function decode(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 2048));
  const charset =
    /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
