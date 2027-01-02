/**
 * Scores for a Librarian run (milestone 17, decision 322): how well the pages it wrote rest on the
 * library, how much it rewrote, the contradictions it reported and what it cost. Computed without
 * a model, from what the run left in D1, so every run is scored and recorded runs in tests are
 * scored the same way as live ones.
 *
 * Every stored sentence already cites a source that exists (the page check refuses anything else),
 * so the citation score here is support: how much of a sentence's wording is found in the sources
 * it cites. A sentence whose content words are mostly absent from its sources is counted as
 * unsupported: the likeliest place for the model's own knowledge to slip in (decision 226).
 */
import { doubt, supportOf } from "./claims";
import { Encyclopedia } from "./pages";
import { citationsIn, normalise, refKey, sentencesOf } from "./text";

/** How much of a page a revision rewrote: 0 when every sentence stayed, 1 when none did. */
export function churn(before: string, after: string): number {
  const a = new Set(sentencesOf(before).map((s) => normalise(s.text)));
  const b = new Set(sentencesOf(after).map((s) => normalise(s.text)));
  const size = Math.max(a.size, b.size);
  if (!size) return 0;
  let kept = 0;
  for (const s of b) if (a.has(s)) kept++;
  return 1 - kept / size;
}

/**
 * The sentences a revision wrote or changed. Sentences it kept from the revision before were
 * scored by the run that wrote them, so counting them again would dilute this run's score.
 */
export function written(before: string | null, after: string) {
  const kept = new Set(sentencesOf(before ?? "").map((s) => normalise(s.text)));
  return sentencesOf(after).filter((s) => !kept.has(normalise(s.text)));
}

/** What a run cost, as the metering hook added it up. */
export interface RunCost {
  modelCalls: number;
  /** Every token of the prompts, and how many of them the provider's cache was read for and given. */
  inputUnits: number;
  cacheReadUnits: number;
  cacheWriteUnits: number;
  outputUnits: number;
  costMicroEur: number;
}

export interface RunScores extends RunCost {
  /** Items the run took in (compile runs), for the cost per article. */
  items: number;
  /** Revisions the run wrote, and the distinct pages they belong to. */
  revisions: number;
  pages: number;
  sentences: number;
  /** Mean support of the sentences written or changed (0 to 1), or null when there were none. */
  support: number | null;
  /** Sentences below the support threshold. */
  unsupported: number;
  /** Mean share rewritten of the pages that already had text, or null when there were none. */
  churn: number | null;
  /** Contradiction cards the run posted. */
  contradictions: number;
  /** Cost per item taken in, for runs that took items in. */
  costPerItemMicroEur: number | null;
}

/**
 * Scores the run from what it wrote: its revisions are those of the activities it logged, its
 * contradictions the cards it posted.
 */
export async function scoreRun(
  db: D1Database,
  userId: string,
  runId: string,
  cost: RunCost,
  items: number,
): Promise<RunScores> {
  const { results: revisions } = await db
    .prepare(
      `SELECT r.page_id, r.revision, r.body,
         (SELECT p.body FROM page_revisions p WHERE p.page_id = r.page_id AND p.revision = r.revision - 1) AS before
       FROM page_revisions r JOIN activities a ON a.id = r.activity_id
       WHERE r.user_id = ? AND a.user_id = ? AND a.run_id = ?
       ORDER BY r.created_at`,
    )
    .bind(userId, userId, runId)
    .all<{ page_id: string; revision: number; body: string; before: string | null }>();
  const pages = new Encyclopedia(db, userId);
  let sentences = 0;
  let supportSum = 0;
  let unsupported = 0;
  const churns: number[] = [];
  for (const revision of revisions) {
    if (!revision.body.trim()) continue;
    const sources = await pages.resolve(citationsIn(revision.body));
    for (const sentence of written(revision.before, revision.body)) {
      const cited = sentence.refs
        .map((ref) => sources.get(refKey(ref)))
        .filter((s): s is NonNullable<typeof s> => Boolean(s));
      const score = supportOf(sentence.text, cited);
      sentences++;
      supportSum += score;
      // The sentences the pages mark as ones to check (decision 1832).
      if (!cited.length || doubt(sentence.text, cited)) unsupported++;
    }
    if (revision.before?.trim()) churns.push(churn(revision.before, revision.body));
  }
  const contradictions = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM cards WHERE user_id = ? AND run_id = ? AND kind = 'contradiction'",
    )
    .bind(userId, runId)
    .first<{ n: number }>();
  return {
    ...cost,
    items,
    revisions: revisions.length,
    pages: new Set(revisions.map((r) => r.page_id)).size,
    sentences,
    support: sentences ? round(supportSum / sentences) : null,
    unsupported,
    churn: churns.length ? round(churns.reduce((a, b) => a + b, 0) / churns.length) : null,
    contradictions: contradictions?.n ?? 0,
    costPerItemMicroEur: items ? Math.round(cost.costMicroEur / items) : null,
  };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
