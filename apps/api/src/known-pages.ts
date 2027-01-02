/**
 * Which pages the member already knows, by the page and not by its exact address: feed entries and
 * search results carry tracking parameters as a rule, and a save recognises its page the same way
 * (`Library.savedPage`). Every place that suggests something asks this one function (issue #1005).
 */
import { pageKey, pageSites } from "@library/schema";

/**
 * `kept`: in the library. `declined`: suggested before and declined, which is remembered (decision
 * 229). `suggested`: suggested before in any other way. A suggestion that faded counts for nothing:
 * it may be offered again.
 */
export type Known = "kept" | "declined" | "suggested";

/** What is known of these addresses, by address; one that is new to the member has no line. */
export async function knownPages(
  db: D1Database,
  userId: string,
  urls: readonly string[],
): Promise<Map<string, Known>> {
  const hosts = [...new Set(urls.flatMap(pageSites))];
  const known = new Map<string, Known>();
  if (!hosts.length) return known;
  // An item has its site; a suggestion has its address alone, which its index finds by how it
  // begins. So only the rows of these sites are read, however large the library is.
  const starts = hosts.flatMap((host) =>
    ["https://", "https://www.", "http://", "http://www."].map((scheme) => scheme + host),
  );
  const [items, suggestions] = await Promise.all([
    db
      .prepare(
        `SELECT i.url FROM json_each(?2) s CROSS JOIN items i ON i.user_id = ?1 AND i.site = s.value
         WHERE i.deleted_at IS NULL`,
      )
      .bind(userId, JSON.stringify(hosts))
      .all<{ url: string }>(),
    db
      .prepare(
        // After a host comes a "/", or a ":" before a port, and ";" is the character after that.
        `SELECT a.url, a.state FROM json_each(?2) s CROSS JOIN acquisitions a INDEXED BY acquisitions_user_url
           ON a.user_id = ?1 AND a.url >= s.value || '/' AND a.url < s.value || ';'
         WHERE a.state != 'withdrawn'`,
      )
      .bind(userId, JSON.stringify(starts))
      .all<{ url: string; state: string }>(),
  ]);
  const byKey = new Map<string, Known>();
  for (const { url, state } of suggestions.results) {
    const key = pageKey(url);
    if (byKey.get(key) !== "declined")
      byKey.set(key, state === "declined" ? "declined" : "suggested");
  }
  for (const { url } of items.results) byKey.set(pageKey(url), "kept");
  for (const url of urls) {
    const state = byKey.get(pageKey(url));
    if (state) known.set(url, state);
  }
  return known;
}
