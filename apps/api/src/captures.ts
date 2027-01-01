/**
 * What a capture brings with it (decision 198). A saved thread that links to articles saves each
 * article as its own item and links the thread to it (decision 14), as a `links_to` link decided
 * by the capture itself, not by a model.
 */
import { type Block, blueskyPost, type Inline, type Item, serverPost } from "@library/schema";
import { retryIfFailed, startProcessing } from "./actions";
import { changeRow } from "./changes";
import { DayFull } from "./fair-use";
import type { Library } from "./library";
import { newId, now } from "./util";

/** At most this many articles are saved from one thread. */
export const MAX_THREAD_ARTICLES = 3;
const LINKS_TO = "rel-links-to";
/** Hosts that are X itself or its media: mentions, hashtags, other posts and images. */
const X_HOSTS = /(^|\.)(x\.com|twitter\.com|twimg\.com)$/i;

/**
 * Whether an address is a Mastodon server's post without asking it: the address alone is a guess
 * (`/@author/2024` may be an article), but the servers number posts by the time in milliseconds
 * and 16 bits more, which is 17 digits or longer since 2016.
 */
const surelyPost = (url: URL) => (serverPost(url)?.length ?? 0) >= 17;

/**
 * The articles a thread links to: web links in the author's own posts, not in quoted posts, in
 * the order they appear, without duplicates.
 */
export function threadArticleLinks(blocks: Block[]): { url: string; text: string }[] {
  const found = new Map<string, string>();
  const visit = (inlines: Inline[]) => {
    for (const inline of inlines) {
      if (!("text" in inline) || !inline.href) continue;
      let url: URL;
      try {
        url = new URL(inline.href);
      } catch {
        continue;
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
      if (X_HOSTS.test(url.hostname)) continue;
      if (blueskyPost(url) || surelyPost(url)) continue;
      url.hash = "";
      if (!found.has(url.href)) found.set(url.href, inline.text.trim());
    }
  };
  for (const block of blocks) {
    // Quoted posts are someone else's; headings and images carry no shared articles.
    if (block.type === "paragraph" || block.type === "list") visit(blockInlines(block));
  }
  return [...found].slice(0, MAX_THREAD_ARTICLES).map(([url, text]) => ({ url, text }));
}

function blockInlines(block: Block): Inline[] {
  if (block.type === "paragraph") return block.content;
  if (block.type === "list") return block.items.flatMap((item) => item.flatMap(blockInlines));
  return [];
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
): Promise<string[]> {
  const db = env.DB;
  const linked: string[] = [];
  for (const { url, text } of threadArticleLinks(blocks)) {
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
