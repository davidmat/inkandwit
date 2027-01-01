/**
 * The admin's side of shared work (decisions 999 and 1001): how much is kept, and taking away all
 * that was made from one address, for a page whose owner asks for it or that should not be there.
 * The work is the shared work Worker's, so a change and its audit record cannot be one batch: the
 * record is written first, with whether the address was removed before, and a change the Worker
 * then did not make leaves a second record that says so. A record names the hash of the address,
 * as the Worker itself does, and never the address, which the admin typed (decision 800).
 */
import { type Failed, type PortalSharedWork, SHARED_REMOVED_AT_ONCE } from "@library/schema";
import { type Actor, auditRecord } from "./admin-audit";
import { sharedSource, sharedWork } from "./shared-work";

const NOT_HERE: Failed = { error: "Shared work does not answer. Try again later.", kind: "away" };
const NO_ADDRESS: Failed = {
  kind: "refused",
  error:
    "Nothing is ever kept for this address: it is no web address, it has a question mark, a sign-in, a port or a long code in it, or it is a post on X.",
};

export async function portalSharedWork(env: Pick<Env, "SHARED">): Promise<PortalSharedWork> {
  try {
    const figures = await sharedWork(env)?.figures();
    return figures ? { here: true, figures } : { here: false, figures: [] };
  } catch (error) {
    console.warn("shared work gave no figures", { error: (error as Error).name });
    return { here: false, figures: [] };
  }
}

/**
 * Removes all work made from the address and keeps none from then on, or lets the address in
 * again. Removing twice is safe: the second finds nothing.
 */
export async function setSharedRemoved(
  env: Pick<Env, "DB" | "SHARED">,
  actor: Actor,
  address: string,
  removed: boolean,
): Promise<{ removed: number } | Failed> {
  const api = sharedWork(env);
  if (!api) return NOT_HERE;
  // A page is shared as it is read over https, however the admin was given its address.
  const source = await sharedSource(
    String(address)
      .trim()
      .replace(/^http:/i, "https:"),
  );
  if (!source) return NO_ADDRESS;
  let before: boolean;
  try {
    before = await api.removed(source);
  } catch (error) {
    // Nothing was asked for yet, so there is nothing to record.
    console.warn("shared work did not answer", { error: (error as Error).name });
    return NOT_HERE;
  }
  const action = removed ? "shared.remove" : "shared.allow";
  await auditRecord(env.DB, actor, action, source, {
    before: { removed: before },
    after: { removed },
  }).run();
  try {
    if (removed) return { removed: await api.remove(source) };
    await api.allow(source);
    return { removed: 0 };
  } catch (error) {
    console.warn("shared work was not changed", { error: (error as Error).name });
    // The record above says it was asked for: this one says it may not have happened.
    await auditRecord(env.DB, actor, "shared.unanswered", source, {
      after: { asked: action },
    }).run();
    return NOT_HERE;
  }
}

/**
 * Tells the Worker again which addresses were removed (decision 1512). Its own list is in no
 * backup, and a removal was promised to somebody, so it must outlive that database. The audit log
 * is backed up, only grows, and holds the hash of each: an address is removed when the last of
 * its records that changed it says so. A removal the Worker did not answer counts, since it was
 * asked for.
 */
export async function repeatSharedRemovals(
  env: Pick<Env, "DB" | "SHARED">,
  actor: Actor,
): Promise<{ told: number } | Failed> {
  const api = sharedWork(env);
  if (!api) return NOT_HERE;
  const { results } = await env.DB.prepare(
    `SELECT subject AS source FROM (
       SELECT subject, action, MAX(seq) FROM admin_audit
       WHERE action IN ('shared.remove', 'shared.allow') AND subject IS NOT NULL GROUP BY subject)
     WHERE action = 'shared.remove'`,
  ).all<{ source: string }>();
  await auditRecord(env.DB, actor, "shared.repeat", null, {
    after: { removed: results.length },
  }).run();
  try {
    // Many in one call: a call for each would meet the limit on what one request may ask, and
    // asking again would stop at the same place.
    for (let from = 0; from < results.length; from += SHARED_REMOVED_AT_ONCE)
      await api.removeAll(
        results.slice(from, from + SHARED_REMOVED_AT_ONCE).map(({ source }) => source),
      );
    return { told: results.length };
  } catch (error) {
    // Those told so far stay removed, and asking again begins from the first.
    console.warn("shared work was not told every removal", { error: (error as Error).name });
    await auditRecord(env.DB, actor, "shared.unanswered", null, {
      after: { asked: "shared.repeat" },
    }).run();
    return NOT_HERE;
  }
}
