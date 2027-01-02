/**
 * The Librarian's runs that look for something new to read: new feed entries, the week's web
 * search, and the references in a highlighted passage. What they pick becomes an Acquisition.
 */
import { CHANGED_ROW, changeRow } from "../../changes";
import { Highlights } from "../../highlights";
import { knownPages } from "../../known-pages";
import { Library } from "../../library";
import { authorKey, avoids, Members, saidByOwner, siteOf } from "../../membership";
import { freshReferences } from "../../references";
import { avoidedSubjects, excludedBy, libraryEvidence } from "../../specific";
import { registerOf } from "../../store/database";
import { now } from "../../util";
import type { TaskHost } from "../host";
import { FEEDS_EVERY_MS } from "../idle";
import { declinedLately, material, oneLine } from "../prompts";
import type { RunReceipt } from "../runtime";
import { SEARCHES_PER_RUN } from "../suggest";

/** Topics one discovery run searches on. */
const DISCOVER_TOPICS = 5;
/** Feed entries one reading run looks at. */
const ENTRIES_PER_RUN = 40;
/**
 * The most it looks at when more than that would expire before the next reading: what the hourly
 * readings of before could have taken in meanwhile.
 */
const EXPIRING_PER_RUN = 240;
/** An entry that expires within two readings is read in this one: the next may be late. */
const SOON_MS = 2 * FEEDS_EVERY_MS;

/** Whether a host is this site, or a part of it. */
function isOfSite(host: string | null, site: string): boolean {
  const key = site.trim().toLowerCase();
  return host !== null && key !== "" && (host === key || host.endsWith(`.${key}`));
}

/**
 * Reads new feed entries: the ones Membership or the profile rule out are read and set
 * aside without the model; the rest go to the model, which promotes its picks to Acquisitions.
 */
export async function readPeriodicals(host: TaskHost, operationId: string): Promise<RunReceipt> {
  const env = host.env();
  const userId = host.userId();
  // A run is made once; the cron's later calls leave new entries unread for the next reading
  // instead of marking them read with no run to see them (#256).
  const already = host.submittedFor(operationId);
  if (already) return already;
  if (!(await host.admits("periodicals")))
    return { runId: "", status: "skipped", reason: "fair use: discovery waits" };
  const at = now();
  const { results: waiting } = await env.DB.prepare(
    `SELECT e.id, e.url, e.title, e.author, e.summary, e.expires_at, s.title AS source, s.address, s.site_url
     FROM entries e JOIN sources s ON s.id = e.source_id
     WHERE e.user_id = ? AND e.state = 'unread' AND e.deleted_at IS NULL AND e.expires_at > ?
     ORDER BY (e.expires_at <= ?) DESC, e.sort_at DESC LIMIT ?`,
  )
    .bind(userId, at, at + SOON_MS, EXPIRING_PER_RUN)
    .all<{
      id: string;
      url: string;
      title: string | null;
      author: string | null;
      summary: string | null;
      expires_at: number;
      source: string | null;
      address: string;
      site_url: string | null;
    }>();
  const expiring = waiting.filter((entry) => entry.expires_at <= at + SOON_MS).length;
  const results = waiting.slice(0, Math.max(ENTRIES_PER_RUN, expiring));
  if (!results.length) return { runId: "", status: "skipped", reason: "no new entries" };

  const members = new Members(env.DB, userId);
  const [membership, interests, known] = await Promise.all([
    members.get(),
    members.interests(),
    knownPages(
      env.DB,
      userId,
      results.map((entry) => entry.url),
    ),
  ]);
  const avoided = interests.filter(avoids);
  const candidates = results.filter((entry) => {
    const texts = [entry.title, entry.summary, entry.url];
    if (known.has(entry.url) || excludedBy(membership.settings.exclusions, texts)) return false;
    const site = siteOf(entry.url);
    const own = [siteOf(entry.address), siteOf(entry.site_url)];
    return !avoided.some((i) => {
      if (i.kind === "author")
        return authorKey(entry.author)?.toLowerCase() === i.key.toLowerCase();
      if (i.kind === "topic") return excludedBy([i.key], texts) !== null;
      // The member subscribes to this site: only their own word takes its entries out.
      return isOfSite(site, i.key) && (saidByOwner(i) || !own.some((s) => isOfSite(s, i.key)));
    });
  });
  // Every entry looked at is read by the Librarian (docs/data-model.md, Entry states). They are
  // marked before the run is submitted, so the run never sees one still unread. They come back
  // for the next try when the submit fails (#256), or the run later does (`pi.ts`, decision 1811).
  const ids = results.map((entry) => entry.id);
  const markRead = () => markEntries(env.DB, userId, ids, at, "read");
  if (!candidates.length) {
    await markRead();
    return { runId: "", status: "done", reason: "nothing new fits Membership and the profile" };
  }
  const list = candidates
    .map(
      (e) =>
        `- [entry:${e.id}] ${oneLine(e.title ?? e.url, 300)}${e.source ? ` (${oneLine(e.source, 100)})` : ""}${
          e.author ? `, by ${oneLine(e.author, 100)}` : ""
        }\n  ${oneLine(e.summary ?? "", 300)}`,
    )
    .join("\n");
  const [evidence, declined] = await Promise.all([
    avoidedSubjects(env.DB, userId).then((avoid) => libraryEvidence(env.DB, userId, avoid)),
    declinedLately(env.DB, userId),
  ]);
  await markRead();
  const receipt = await host
    .submit(
      "periodicals",
      operationId,
      `New feed entries to read:\n${material(list, "feeds")}\n\nWhat the owner has been reading:\n${material(evidence, "the library")}${declined}\n\nPromote only entries that clearly continue something above: a follow-up to an item, an answer or counterpoint to a highlight, more on a page. Call propose_acquisition with the entry's id, because (the items, highlights or pages it continues) and a reason that names them and says what the entry adds. An entry that is merely on one of the owner's Topics is not enough. Skip the rest; they stay in Feeds.`,
      {
        shown: { entries: candidates.map((e) => e.id) },
        pending: JSON.stringify({ ids, at } satisfies Taken),
      },
    )
    .catch(async (error) => {
      await markEntries(env.DB, userId, ids, at, "unread").catch(() => {});
      throw error;
    });
  return receipt;
}

/** Makes the feeds due for the next tick, for a reading that failed (decision 1811). */
export async function feedsAgain(host: Pick<TaskHost, "env" | "userId">): Promise<void> {
  await registerOf(host.env().DB)
    .prepare("UPDATE users SET librarian_feeds_at = ? WHERE id = ?")
    .bind(now(), host.userId())
    .run();
}

/** What a run took out of the library's waiting lists before it began, and when. */
export interface Taken {
  ids: string[];
  at: number;
}

/**
 * Marks entries as read by the Librarian, or gives back the ones it marked at `at`: an entry the
 * member read or kept since then stays as it is.
 */
export async function markEntries(
  db: D1Database,
  userId: string,
  ids: string[],
  at: number,
  to: "read" | "unread",
): Promise<void> {
  const from = to === "read" ? "unread" : "read";
  await db.batch(
    ids.flatMap((id) => [
      db
        .prepare(
          "UPDATE entries SET state = ?, updated_at = ? WHERE user_id = ? AND id = ? AND state = ? AND (? = 'unread' OR updated_at = ?)",
        )
        .bind(to, at, userId, id, from, from, at),
      // Only when the update above changed this entry (#263).
      changeRow(db, userId, "entry", id, { state: to, updatedAt: at }, "upsert", CHANGED_ROW),
    ]),
  );
}

/**
 * Searches the web for what takes the owner's reading further (decisions 186 and 460): the run
 * sees the Topics the profile weighs most, then the largest, never one the owner avoids, the
 * interests written in Membership, and the owner's recent items, highlights and pages, and builds
 * its searches from those. It suggests its picks as Acquisitions, each tied to what it builds on.
 */
export async function discover(host: TaskHost, operationId: string): Promise<RunReceipt> {
  const env = host.env();
  const userId = host.userId();
  if (!(await host.admits("discover")))
    return { runId: "", status: "skipped", reason: "fair use: discovery waits" };
  const members = new Members(env.DB, userId);
  const [membership, interests, largest] = await Promise.all([
    members.get(),
    members.interests(),
    env.DB.prepare(
      `SELECT t.name, COUNT(it.item_id) AS items FROM topics t
       JOIN item_topics it ON it.topic_id = t.id AND it.deleted_at IS NULL
       WHERE t.user_id = ? AND t.deleted_at IS NULL GROUP BY t.id ORDER BY items DESC, t.name LIMIT 20`,
    )
      .bind(userId)
      .all<{ name: string; items: number }>(),
  ]);
  const avoided = new Set(
    interests.filter((i) => i.kind === "topic" && avoids(i)).map((i) => i.key.toLowerCase()),
  );
  const liked = interests
    .filter((i) => i.kind === "topic" && i.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map((i) => i.key);
  const topics: string[] = [];
  for (const name of [...liked, ...largest.results.map((t) => t.name)]) {
    if (topics.length >= DISCOVER_TOPICS) break;
    if (avoided.has(name.toLowerCase())) continue;
    if (!topics.some((t) => t.toLowerCase() === name.toLowerCase())) topics.push(name);
  }
  const written = membership.settings.interests;
  if (!topics.length && !written.length)
    return { runId: "", status: "skipped", reason: "no Topics or interests to search on yet" };
  const lines = [
    ...topics.map((t) => `- Topic: ${t}`),
    ...written.map((i) => `- Interest from Membership: ${i}`),
  ].join("\n");
  const [evidence, declined] = await Promise.all([
    avoidedSubjects(env.DB, userId).then((avoid) => libraryEvidence(env.DB, userId, avoid)),
    declinedLately(env.DB, userId),
  ]);
  return host.submit(
    "discover",
    operationId,
    `Weekly discovery. The owner's Topics and interests:\n${lines}\n\nWhat the owner actually saved, highlighted and has in the Encyclopedia:\n${material(evidence, "the library")}${declined}\n\nFind new material that takes this particular reading further. Build every search from something specific above (a named idea, claim, method, person, project or tool in an item or a highlight, or an open question on a page), never from a Topic name alone: searching "artificial intelligence" finds primers the owner does not need. A search names the idea, claim, person, title or tool; never put the owner's highlighted passages or notes into a search, which goes to an outside provider. Look for the next step: a follow-up by the same author, the primary source behind a claim, a serious counterpoint, a deeper treatment of a passage they highlighted. Use search_web (at most ${SEARCHES_PER_RUN} searches; search the library first if you need more of what the owner has). Prefer substantial, recent pieces from good sources over news and listicles; never suggest an overview, introduction, "what is" page or encyclopedia article, which are refused. Skip results marked as already in the library, suggested or declined, and anything Membership excludes. Suggest only what is clearly worth the owner's time with propose_acquisition: the url as the search gave it, because (the items, highlights or pages it builds on) and a reason that names them and says what this adds, such as “Goes past the passage you highlighted in [title] on X: …”. If nothing is good enough, suggest nothing.`,
  );
}

/** Follows the references cited in a highlighted passage (decision 43). */
export async function followReferences(
  host: TaskHost,
  operationId: string,
  highlightId: string,
): Promise<RunReceipt> {
  const env = host.env();
  const userId = host.userId();
  const highlight = await new Highlights(env.DB, userId).get(highlightId);
  if (!highlight) return { runId: "", status: "skipped", reason: "no such highlight" };
  const item = await new Library(env.DB, userId).getItem(highlight.itemId);
  if (!item) return { runId: "", status: "skipped", reason: "nothing to read" };
  // The passage is the item's content, so a "do not process" item's references are not followed.
  if (item.doNotProcess) return { runId: "", status: "skipped", reason: "do not process" };
  const fresh = await freshReferences(env.DB, userId, highlightId);
  if (!fresh.length) return { runId: "", status: "skipped", reason: "no new references" };
  if (!(await host.admits("references")))
    return { runId: "", status: "skipped", reason: "fair use: discovery waits" };
  return host.submit(
    "references",
    operationId,
    `The owner highlighted this passage in [item:${item.id}]:\n\n${material(
      `“${oneLine(item.title ?? item.url, 300)}”\n> ${highlight.quote}\n\nIt cites:\n${fresh
        .map((r) => `- ${r.url} ("${oneLine(r.text, 300)}")`)
        .join("\n")}`,
    )}${await declinedLately(env.DB, userId)}\n\nA highlighted citation is a strong sign of interest. Suggest the one most worth reading with propose_acquisition (the url as it stands above, and a reason that names the passage). If none is worth it, such as navigation, an encyclopedia article or the author's own home page, suggest nothing.`,
    {
      highlightId,
      shown: { addresses: fresh.map((r) => ({ url: r.url, title: r.text })) },
    },
  );
}
