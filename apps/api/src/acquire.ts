/**
 * Saving a Periodicals entry and accepting an Acquisition: both make an item through the normal
 * pipeline. The web app's routes and an outside assistant (over MCP) share them; an assistant's
 * call passes `extra`, which logs the item's creation in the same transaction.
 */
import type { Acquisition, Enclosure, Entry, Item } from "@library/schema";
import { retryIfFailed, startProcessing } from "./actions";
import { Acquisitions } from "./bulletin";
import { episodeHtml, isAudioEnclosure } from "./episode-page";
import { Library } from "./library";
import { Periodicals } from "./periodicals";
import { newId } from "./util";

/**
 * More statements for the save, such as an assistant's activity record. `created` is false when
 * the page was already kept and the save answered with that item (decision 752): the record's
 * undo must then leave the item alone.
 */
type Extra = (item: Item, created: boolean) => D1PreparedStatement[];

/** Saves an entry as an item, or finds the item it was saved as. */
export async function saveEntry(
  env: Env,
  userId: string,
  entryId: string,
  origin: Record<string, string> = {},
  extra?: Extra,
  made?: number,
): Promise<
  "missing" | { error: string; itemId: string } | { entry: Entry; itemId: string; created: boolean }
> {
  const periodicals = new Periodicals(env.DB, userId);
  const library = new Library(env.DB, userId);
  const entry = await periodicals.getEntry(entryId);
  if (!entry) return "missing";
  if (entry.itemId && (await library.getItem(entry.itemId)))
    return { entry, itemId: entry.itemId, created: false };
  // An entry whose page the owner already keeps is saved as that item, not a copy (#340).
  const kept = await library.savedPage(entry.url, false);
  if (kept) {
    await retryIfFailed(env, library, kept);
    const saved = await periodicals.markSaved(entry.id, kept.item.id, made);
    const logged = extra?.(kept.item, false) ?? [];
    if (logged.length) await env.DB.batch(logged);
    return { entry: saved ?? entry, itemId: kept.item.id, created: false };
  }
  // The entry is taken for the new item in the item's own batch, so two saves at once make one
  // item; the save that loses returns the item the other one made (issue #260).
  const itemId = newId();
  let item: Item;
  try {
    item = await library.createItem(entry.url, {
      id: itemId,
      origin: { from: "periodicals", entryId: entry.id, sourceId: entry.sourceId, ...origin },
      extra: (made) => [
        ...periodicals.saveClaimStatements(entry.id, itemId),
        ...(extra ? extra(made, true) : []),
      ],
    });
  } catch (error) {
    const taken = String(error).includes("malformed JSON")
      ? await periodicals.getEntry(entryId)
      : null;
    if (!taken?.itemId) throw error;
    return { entry: taken, itemId: taken.itemId, created: false };
  }
  const saved = await periodicals.markSaved(entry.id, item.id, made);
  // An episode whose audio the feed attaches is kept as audio, whatever its web page plays
  // (decision 852): the feed's own text and the file are written as its page.
  const episode = await episodeOfEntry(env.DB, userId, entry);
  const failed = await startProcessing(env, library, item.id, episode ?? undefined);
  if (failed) return { error: failed, itemId: item.id };
  return { entry: saved ?? entry, itemId: item.id, created: true };
}

/** An entry with an audio enclosure, as an episode's page; null for any other entry. */
async function episodeOfEntry(
  db: D1Database,
  userId: string,
  entry: Entry,
): Promise<string | null> {
  const row = await db
    .prepare("SELECT enclosures, content, image FROM entries WHERE user_id = ? AND id = ?")
    .bind(userId, entry.id)
    .first<{ enclosures: string | null; content: string | null; image: string | null }>();
  let enclosures: Enclosure[] = [];
  try {
    enclosures = JSON.parse(row?.enclosures ?? "[]") as Enclosure[];
  } catch {
    return null;
  }
  const audio = enclosures.find(isAudioEnclosure);
  if (!audio) return null;
  return episodeHtml(
    {
      title: entry.title,
      show: entry.sourceTitle,
      author: entry.author,
      audio: audio.url,
      image: row?.image ?? entry.image,
      published: entry.publishedAt ? new Date(entry.publishedAt).toISOString() : null,
      notes: row?.content ?? entry.summary,
    },
    entry.url,
  );
}

/** Accepts a pending suggestion: its entry or address is saved and the suggestion is decided. */
export async function acceptAcquisition(
  env: Env,
  userId: string,
  acquisition: Acquisition,
  extra?: Extra,
): Promise<
  | "gone"
  | "taken"
  | { error: string; itemId: string }
  | { acquisition: Acquisition; itemId: string }
> {
  const acquisitions = new Acquisitions(env.DB, userId);
  const claim = await acquisitions.claim(acquisition.id);
  if (claim === null) return "taken";
  try {
    return await accept(env, userId, acquisition, acquisitions, claim, extra);
  } finally {
    // Gives the claim back if the accept recorded nothing (a recorded one has cleared it).
    await acquisitions.release(acquisition.id, claim);
  }
}

async function accept(
  env: Env,
  userId: string,
  acquisition: Acquisition,
  acquisitions: Acquisitions,
  claim: number,
  extra?: Extra,
): Promise<
  | "gone"
  | "taken"
  | { error: string; itemId: string }
  | { acquisition: Acquisition; itemId: string }
> {
  const origin = { from: "acquisitions", acquisitionId: acquisition.id };
  let itemId: string;
  if (acquisition.entryId) {
    const saved = await saveEntry(env, userId, acquisition.entryId, origin, extra);
    if (saved === "missing") return "gone";
    if ("error" in saved) return saved;
    itemId = saved.itemId;
  } else {
    const library = new Library(env.DB, userId);
    // A suggested address the owner saved in the meantime is that item, not a copy (#340).
    const kept = await library.savedPage(acquisition.url, false);
    if (kept) {
      await retryIfFailed(env, library, kept);
      const logged = extra?.(kept.item, false) ?? [];
      if (logged.length) await env.DB.batch(logged);
      itemId = kept.item.id;
    } else {
      const item = await library.createItem(acquisition.url, {
        ...(acquisition.title ? { title: acquisition.title } : {}),
        origin,
        ...(extra ? { extra: (made: Item) => extra(made, true) } : {}),
      });
      const failed = await startProcessing(env, library, item.id);
      if (failed) return { error: failed, itemId: item.id };
      itemId = item.id;
    }
  }
  const decided = await acquisitions.decide(acquisition.id, "accepted", itemId, claim);
  // Only after a claim went stale and another request took it over; that one records its item.
  if (decided === "taken") return "taken";
  return { acquisition: decided ?? acquisition, itemId };
}
