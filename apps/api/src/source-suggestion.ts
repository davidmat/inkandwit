/**
 * A source for Feeds, suggested where the member's saves keep coming from (decision 1825). It is
 * made in code, with no model: the sites are counted, the address is one a feed was read at, as
 * the Subscribe dialog looks for it, and the reason is the count. So the card's Subscribe works.
 */
import { connectorList } from "@library/sources";
import { Cards } from "./cards";
import { avoids, Members, siteOf } from "./membership";
import { Periodicals, sourceAddress } from "./periodicals";
import { excludedBy } from "./specific";
import { now } from "./util";

const DAY = 24 * 3600_000;
/** Saves from one site, within `SAVES_WITHIN_DAYS`, that make it worth following. */
const SAVES = 3;
const SAVES_WITHIN_DAYS = 90;
/** One suggestion a week at most. */
const EVERY_DAYS = 7;
/** A site without a feed is looked at again after this long. */
const LOOK_AGAIN_DAYS = 30;
/** Sites looked at in one review: each look reads several addresses. */
const LOOKS = 2;
/** The newest saves the card names. */
const NAMED = 3;

/** What a look for the sources of an address answers: the first is the best. */
export type FindSources = (
  kind: string,
  values: Record<string, string>,
) => Promise<{ settings: Record<string, string>; title: string | null }[]>;

/**
 * Looks for one source to suggest and posts its card. `looked` is when each site was looked at
 * before, and the answer is that record as it is now, for the caller to keep.
 */
export async function suggestKeptSource(
  db: D1Database,
  userId: string,
  {
    looked,
    runId = null,
    at = now(),
    find = onTheWeb(db, userId),
  }: { looked: Record<string, number>; runId?: string | null; at?: number; find?: FindSources },
): Promise<Record<string, number>> {
  const next = Object.fromEntries(
    Object.entries(looked).filter(([, when]) => when > at - LOOK_AGAIN_DAYS * DAY),
  );
  const recent = await db
    .prepare(
      `SELECT 1 FROM cards WHERE user_id = ? AND created_at > ? AND kind = 'source_suggestion'
         AND origin = 'automatic' AND deleted_at IS NULL LIMIT 1`,
    )
    .bind(userId, at - EVERY_DAYS * DAY)
    .first();
  if (recent) return next;
  // An item marked "do not process" counts for nothing: its site is not asked for anything.
  const { results: sites } = await db
    .prepare(
      `SELECT site, COUNT(*) AS saves, MAX(created_at) AS latest, url FROM items
       WHERE user_id = ? AND created_at > ? AND deleted_at IS NULL AND do_not_process = 0
         AND site IS NOT NULL
       GROUP BY site HAVING COUNT(*) >= ? ORDER BY saves DESC, latest DESC LIMIT 20`,
    )
    .bind(userId, at - SAVES_WITHIN_DAYS * DAY, SAVES)
    .all<{ site: string; saves: number; latest: number; url: string }>();
  if (!sites.length) return next;
  const members = new Members(db, userId);
  const [membership, interests, sources] = await Promise.all([
    members.get(),
    members.interests(),
    new Periodicals(db, userId).listSources(),
  ]);
  const followed = new Set(sources.flatMap((s) => [siteOf(s.address), siteOf(s.siteUrl)]));
  const avoided = new Set(
    interests.filter((i) => i.kind === "site" && avoids(i)).map((i) => i.key.toLowerCase()),
  );
  const cards = new Cards(db, userId);
  const kinds = connectorList().filter((c) => c.finds);
  let looks = 0;
  for (const { site, saves, url } of sites) {
    if (looks >= LOOKS) break;
    if (followed.has(site) || avoided.has(site) || next[site] !== undefined) continue;
    if (excludedBy(membership.settings.exclusions, [site])) continue;
    looks++;
    next[site] = at;
    for (const { kind, fields } of kinds) {
      const field = fields.find((f) => f.type === "url");
      if (!field) continue;
      // A look that fails (a site that is down) is a look: it comes round again in a month.
      const [found] = await find(kind, { [field.name]: new URL("/", url).href }).catch(() => []);
      const address = found && sourceAddress(kind, found.settings);
      if (!found || !address || sources.some((s) => s.kind === kind && s.address === address))
        continue;
      // Never one that was suggested before and dismissed, nor one that waits on the board.
      const before = await cards.sourceSuggested(kind, address);
      if (before !== null && before !== "faded") continue;
      const { results: items } = await db
        .prepare(
          `SELECT id FROM items WHERE user_id = ? AND site = ? AND deleted_at IS NULL
             AND do_not_process = 0 ORDER BY created_at DESC LIMIT ?`,
        )
        .bind(userId, site, NAMED)
        .all<{ id: string }>();
      await cards.post(
        {
          kind: "source_suggestion",
          body: `${saves} of your saves in the last three months came from ${site}. Subscribe to ${
            found.title ? `“${found.title}”` : "it"
          } to see what is new there in Feeds.`,
          refs: items.map(({ id }) => ({ type: "item" as const, id })),
          data: { source: { kind, settings: found.settings, title: found.title } },
          runId,
        },
        at,
      );
      return next;
    }
  }
  return next;
}

/** The look the Subscribe dialog makes (decision 1010), without the sources followed already. */
function onTheWeb(db: D1Database, userId: string): FindSources {
  return async (kind, values) => {
    const result = await new Periodicals(db, userId).discover(kind, values);
    return "error" in result ? [] : result.sources.filter((source) => !source.sourceId);
  };
}
