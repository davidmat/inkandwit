/**
 * What a capture brings with it (decision 198). A saved thread that links to articles saves each
 * article as its own item and links the thread to it (decision 14), as a `links_to` link decided
 * by the capture itself, not by a model.
 */
import { type Block, blueskyPost, type Inline, type Item, surelyServerPost } from "@library/schema";
import { USER_AGENT } from "@library/schema/robot";
import { retryIfFailed, startProcessing } from "./actions";
import { changeRow } from "./changes";
import { DayFull } from "./fair-use";
import type { Library } from "./library";
import { newId, now } from "./util";

/** At most this many articles are saved from one thread. */
export const MAX_THREAD_ARTICLES = 3;
const LINKS_TO = "rel-links-to";
/** X's own short address: it is never saved as it is, only where it leads. */
const SHORT_HOST = "t.co";
const FOLLOW_TIMEOUT_MS = 5_000;
/** At most this many short addresses of one thread are followed: each may take its whole time. */
export const MAX_FOLLOWED = 10;
/** Hosts that are X itself or its media: mentions, hashtags, other posts and images. */
const X_HOSTS = /(^|\.)(x\.com|twitter\.com|twimg\.com)$/i;

/** A link as it is written, and the words it is on. */
export interface SharedLink {
  url: string;
  text: string;
}

/**
 * The links of a thread that may be articles: web links in the author's own posts, in the order
 * they appear, without duplicates. A site extractor that reads posts hands the author's links over
 * apart (`shared`), since the blocks do not say which paragraphs are an Article's body: what an
 * Article cites is not what its author shares (decision 1904). A short address of X's is left in.
 */
function candidates(blocks: Block[], shared: SharedLink[] | undefined): SharedLink[] {
  const links = shared ?? blocks.flatMap(blockLinks);
  const found = new Map<string, string>();
  for (const { url: written, text } of links) {
    if (!URL.canParse(written)) continue;
    const url = new URL(written);
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (X_HOSTS.test(url.hostname)) continue;
    if (blueskyPost(url) || surelyServerPost(url)) continue;
    url.hash = "";
    if (!found.has(url.href)) found.set(url.href, text.trim());
  }
  return [...found].map(([url, text]) => ({ url, text }));
}

const isShort = (url: string) => new URL(url).hostname === SHORT_HOST;

/** The articles a thread links to by their own address: never a short address of X's. */
export function threadArticleLinks(blocks: Block[], shared?: SharedLink[]): SharedLink[] {
  return candidates(blocks, shared)
    .filter(({ url }) => !isShort(url))
    .slice(0, MAX_THREAD_ARTICLES);
}

/** The links of the blocks that hold an author's words. */
function blockLinks(block: Block): SharedLink[] {
  // Quoted posts are someone else's; headings and images carry no shared articles.
  return blockInlines(block).flatMap((inline) =>
    "text" in inline && inline.href ? [{ url: inline.href, text: inline.text }] : [],
  );
}

function blockInlines(block: Block): Inline[] {
  if (block.type === "paragraph") return block.content;
  if (block.type === "list") return block.items.flatMap((item) => item.flatMap(blockInlines));
  return [];
}

/** Follows a short address once: where it leads, or null when it leads nowhere that answers. */
export type FollowLink = (url: string) => Promise<string | null>;

/** A short address answers with where it leads; the page there is not asked for. */
export const followShortLink: FollowLink = async (address) => {
  try {
    const answer = await fetch(address, {
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(FOLLOW_TIMEOUT_MS),
    });
    await answer.body?.cancel().catch(() => {});
    const location = answer.headers.get("location");
    return location ? new URL(location, address).href : null;
  } catch {
    return null;
  }
};

/** The same as `threadArticleLinks`, with each short address followed once (decision 1901). */
async function articlesOf(
  blocks: Block[],
  shared: SharedLink[] | undefined,
  follow: FollowLink,
): Promise<SharedLink[]> {
  const found = new Map<string, string>();
  let followed = 0;
  for (const { url, text } of candidates(blocks, shared)) {
    if (found.size >= MAX_THREAD_ARTICLES) break;
    if (isShort(url) && followed++ >= MAX_FOLLOWED) continue;
    const leads = isShort(url) ? await follow(url) : url;
    for (const link of leads ? threadArticleLinks([], [{ url: leads, text }]) : [])
      if (!found.has(link.url)) found.set(link.url, link.text);
  }
  return [...found].map(([url, text]) => ({ url, text }));
}

/**
 * Saves the articles a thread links to and links the thread to each. An article already in the
 * library is linked, not saved again, and a link that exists is not made twice.
 */
export async function saveThreadArticles(
  env: Env,
  library: Library,
  threadId: string,
  blocks: Block[],
  shared?: SharedLink[],
  follow: FollowLink = followShortLink,
): Promise<string[]> {
  const db = env.DB;
  const linked: string[] = [];
  for (const { url, text } of await articlesOf(blocks, shared, follow)) {
    // The thread itself does not count as the article, should a link lead back to it.
    const kept = await library.savedPage(url, false, threadId);
    if (kept) await retryIfFailed(env, library, kept);
    let articleId = kept?.item.id;
    if (!articleId) {
      let item: Item;
      try {
        item = await library.createItem(url, { origin: { via: "thread", itemId: threadId } });
      } catch (error) {
        // Past the member's saves for the day the thread keeps its links, and no more of its
        // articles are saved: they count as saves like any other.
        if (error instanceof DayFull) break;
        throw error;
      }
      await startProcessing(env, library, item.id);
      articleId = item.id;
    }
    const already = await db
      .prepare(
        `SELECT 1 AS found FROM links WHERE user_id = ? AND source_type = 'item' AND source_id = ?
         AND target_type = 'item' AND target_id = ? AND deleted_at IS NULL`,
      )
      .bind(library.userId, threadId, articleId)
      .first<{ found: number }>();
    if (already) continue;
    const at = now();
    const id = newId();
    const evidence = { source: text, target: "" };
    const explanation = "The thread links to this article.";
    await db.batch([
      db
        .prepare(
          `INSERT INTO links (id, user_id, source_type, source_id, target_type, target_id, relation_type_id,
             explanation, evidence, confidence, decided_by, created_at, updated_at)
           VALUES (?, ?, 'item', ?, 'item', ?, ?, ?, ?, 1, 'capture', ?, ?)`,
        )
        .bind(
          id,
          library.userId,
          threadId,
          articleId,
          LINKS_TO,
          explanation,
          JSON.stringify(evidence),
          at,
          at,
        ),
      changeRow(db, library.userId, "link", id, {
        sourceType: "item",
        sourceId: threadId,
        targetType: "item",
        targetId: articleId,
        relationType: "links_to",
        explanation,
        evidence,
        confidence: 1,
        decidedBy: "capture",
        dismissed: false,
        createdAt: at,
        updatedAt: at,
      }),
    ]);
    linked.push(articleId);
  }
  return linked;
}
