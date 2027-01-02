/**
 * What a save takes from Feeds (#1155): an entry's text as its feed sent it, its picture, its
 * recording and the transcript the feed names, written as a page the pipeline reads like any other.
 */
import { feedBlocks } from "@library/extractor/server";
import type { Block, Enclosure } from "@library/schema";
import { publishedArticle, type SourceIo } from "@library/sources";
import { blocksToHtml, escapeHtml } from "./blocks-html";
import { episodeHtml, isAudioEnclosure } from "./episode-page";
import type { Library } from "./library";
import { sourceIo } from "./periodicals";
import { incomingKey } from "./pipeline";

/** Marks a page written from a feed, so one that cannot be read either is not written again. */
const FROM_FEED = '<meta name="written-from" content="feed">';

/** The first line of an article whose own page could not be read. */
export const FEED_TEXT_NOTE =
  "The page itself could not be read, so this is the text its feed sent.";

interface EntryRow {
  url: string;
  title: string | null;
  author: string | null;
  published_at: number | null;
  summary: string | null;
  content: string | null;
  content_kind: "full" | "excerpt" | "none";
  image: string | null;
  enclosures: string | null;
  source_title: string | null;
  site_url: string | null;
  blocks: string | null;
}

const ENTRY = `SELECT e.url, e.title, e.author, e.published_at, e.summary, e.content, e.content_kind, e.image,
    e.enclosures, COALESCE(s.name, s.title) AS source_title, s.site_url, c.blocks
  FROM entries e
  LEFT JOIN sources s ON s.id = e.source_id AND s.user_id = e.user_id
  LEFT JOIN entry_contents c ON c.entry_id = e.id AND c.user_id = e.user_id AND c.origin = 'feed'`;

export interface FeedPage {
  /** The page to keep in place of the entry's own, when the feed says more than it. */
  html: string | null;
  /** Whether the entry has an address of its own, or opens its source's site for want of one. */
  ownAddress: boolean;
}

/**
 * The page to save an entry from: an episode's when the feed attaches its audio (decision 852),
 * whatever its web page plays, and the feed's text when the entry has no address of its own. Null
 * for any other entry, whose page is read.
 */
export async function pageOfEntry(
  db: D1Database,
  userId: string,
  entryId: string,
): Promise<FeedPage> {
  const row = await db
    .prepare(`${ENTRY} WHERE e.user_id = ? AND e.id = ?`)
    .bind(userId, entryId)
    .first<EntryRow>();
  if (!row) return { html: null, ownAddress: true };
  const ownAddress = !sameAddress(row.url, row.site_url);
  const enclosures = parsed<Enclosure[]>(row.enclosures) ?? [];
  const audio = enclosures.find(isAudioEnclosure);
  if (audio)
    return {
      ownAddress,
      html: episodeHtml(
        {
          title: row.title,
          show: row.source_title,
          author: row.author,
          audio: audio.url,
          transcript: audio.transcript ?? null,
          image: row.image,
          published: isoDate(row.published_at),
          notes: row.content ?? row.summary,
          notesHtml: bodyOf(row),
        },
        row.url,
      ),
    };
  return { ownAddress, html: ownAddress ? null : articleHtml(row) };
}

/**
 * Keeps the feed's text of an item whose page could not be read (a bot check, a page that is
 * gone): when the item was saved from an entry whose feed carries the whole article, its capture
 * starts again from that. The feed may be the member's own, so the page is as private as one
 * their browser sent. Answers whether it did.
 */
export async function keepFeedText(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "INGEST">,
  library: Library,
  itemId: string,
): Promise<boolean> {
  const row = await env.DB.prepare(
    `${ENTRY} WHERE e.user_id = ? AND e.item_id = ? AND e.content_kind = 'full' AND e.deleted_at IS NULL LIMIT 1`,
  )
    .bind(library.userId, itemId)
    .first<EntryRow>();
  if (!row?.blocks) return false;
  const key = incomingKey(library.userId, itemId);
  // A page already waiting there is one the stage could not take: writing another changes nothing.
  if (await env.SNAPSHOTS.head(key)) return false;
  const last = await library.getSnapshot(itemId);
  if (last?.contentType.startsWith("text/html")) {
    const page = await (await env.SNAPSHOTS.get(last.key))?.text();
    if (page?.includes(FROM_FEED)) return false;
  }
  if (!(await library.restartCapture(itemId))) return false;
  await env.SNAPSHOTS.put(key, articleHtml(row, FEED_TEXT_NOTE), {
    httpMetadata: { contentType: "text/html; charset=utf-8" },
  });
  await env.INGEST.send({ stage: "snapshot", userId: library.userId, itemId });
  return true;
}

/**
 * The page of an article its site does not give our server, written from the public feed the site
 * offers (decision 1970); null when that feed has not the whole of it. What is asked and what is
 * read are the same for everybody, so it is a page our server fetched.
 */
export async function publishedPage(
  url: string,
  fetchImpl?: SourceIo["fetch"],
): Promise<string | null> {
  try {
    const found = await publishedArticle(url, sourceIo(fetchImpl));
    const blocks = found && feedBlocks(found.html, url);
    if (!found || !blocks?.length) return null;
    return articleHtml(
      {
        url,
        title: found.title,
        author: found.author,
        published_at: found.published,
        image: found.image,
        source_title: found.site,
        blocks: JSON.stringify(blocks),
      },
      FEED_TEXT_NOTE,
    );
  } catch (error) {
    // The page's own failure stands.
    console.warn("no feed was read for a refused page", (error as Error).message);
    return null;
  }
}

/** An entry as an article's page, with a line above its text when there is something to say. */
function articleHtml(
  row: Pick<
    EntryRow,
    "url" | "title" | "author" | "published_at" | "image" | "source_title" | "blocks"
  > &
    Partial<Pick<EntryRow, "content" | "summary">>,
  note?: string,
): string {
  const title = escapeHtml(row.title?.trim() || row.source_title || "Entry");
  const published = isoDate(row.published_at);
  const meta = (name: string, content: string | null) =>
    content ? `<meta property="${name}" content="${escapeHtml(content)}">` : "";
  return [
    "<!doctype html>",
    `<html><head><meta charset="utf-8"><title>${title}</title>`,
    FROM_FEED,
    `<link rel="canonical" href="${escapeHtml(row.url)}">`,
    `<meta property="og:title" content="${title}">`,
    meta("og:site_name", row.source_title),
    meta("og:image", row.image),
    meta("article:published_time", published),
    row.author ? `<meta name="author" content="${escapeHtml(row.author)}">` : "",
    `</head><body><article><h1>${title}</h1>`,
    note ? `<p><em>${escapeHtml(note)}</em></p>` : "",
    bodyOf(row) ?? `<p>${escapeHtml(row.content ?? row.summary ?? "")}</p>`,
    "</article></body></html>",
  ].join("\n");
}

/** The feed's text with its links, lists and pictures; null when only plain text was kept. */
function bodyOf(row: Pick<EntryRow, "blocks">): string | null {
  const blocks = parsed<Block[]>(row.blocks);
  return blocks?.length ? blocksToHtml(blocks) : null;
}

function parsed<T>(json: string | null): T | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

const isoDate = (at: number | null) => (at === null ? null : new Date(at).toISOString());

const sameAddress = (url: string, site: string | null) =>
  site !== null && url.replace(/\/+$/, "") === site.replace(/\/+$/, "");
