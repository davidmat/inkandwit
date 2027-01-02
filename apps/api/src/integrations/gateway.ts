/**
 * The integrations gateway (milestone 19, criterion 16; decision 844): what every outside service
 * of the app shares. A service is one of `INTEGRATIONS`, and the code that calls it lives in this
 * directory and nowhere else (`apps/api/test/integrations-boundary.test.ts` fails on a call from
 * outside). For each service the gateway holds:
 *
 * - a switch the admin sets in the portal (`integrationOn`). Off, the service is not called;
 * - its state: when a call last succeeded, when one last failed and of what kind, and since when
 *   every call has failed (`integration_state`);
 * - its figures: calls, failed calls and the time they took, a day at a time (`stat_days`).
 *
 * Nothing of a library is kept by any of it: a failure is stored as a kind, never as the error's
 * words, which can hold a saved page's address or a search's words (decision 763).
 */

import {
  INTEGRATION_FAILURES,
  type Integration,
  type IntegrationFailure,
  integrationFigures,
} from "@library/schema";
import { dayStart } from "../fair-use";
import { registerOf } from "../store/database";
import { now } from "../util";

/** The row of `portal_settings` that holds a service's switch. No row means on. */
export function switchKey(id: Integration): string {
  return `integration.${id}`;
}

/** Whether the admin has the service on. It is on until it is turned off. */
export async function integrationOn(given: D1Database, id: Integration): Promise<boolean> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  const row = await db
    .prepare("SELECT value FROM portal_settings WHERE key = ?")
    .bind(switchKey(id))
    .first<{ value: string }>();
  return row?.value !== "0";
}

/** What a switched-off service is called in an error a member or the admin may come to read. */
const NAMES: Record<Integration, string> = {
  x: "reading posts from X",
  websearch: "web search",
  rendering: "page rendering",
  transcripts: "transcribing",
  podcasts: "the podcast directory",
  posts: "reading posts from Bluesky and the open servers like it",
};

/** A service was asked for while the admin has it switched off. */
export class IntegrationOff extends Error {
  constructor(readonly id: Integration) {
    super(`${NAMES[id]} is switched off for now`);
  }
}

/** The kind of failure an HTTP status is; null for an answer that is no failure. 0 is no answer. */
export function failureOfStatus(status: number): IntegrationFailure | null {
  if (status >= 200 && status < 400) return null;
  if (status === 0) return "unreachable";
  if (status === 429) return "limited";
  if (status === 401 || status === 403) return "refused";
  if (status >= 500) return "down";
  return "other";
}

/**
 * The kind of failure an error is: from its `status` when it carries one, else from its words.
 * Only the kind is kept; the words go nowhere.
 */
export function failureOf(error: unknown): IntegrationFailure {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number") return failureOfStatus(status) ?? "other";
  const words = error instanceof Error ? error.message : String(error);
  if (/\b429\b|rate.?limit|too many requests|capacity/i.test(words)) return "limited";
  if (/\b40[13]\b|unauthori[sz]ed|forbidden/i.test(words)) return "refused";
  if (/timed? ?out|network|could not be reached|connection|fetch failed/i.test(words))
    return "unreachable";
  if (/\b5\d\d\b|internal error|unavailable/i.test(words)) return "down";
  return "other";
}

const ADD_SQL = `INSERT INTO stat_days (day, metric, value) VALUES (?, ?, ?)
  ON CONFLICT (day, metric) DO UPDATE SET value = value + excluded.value`;

/**
 * Records one call to a service: its state and the day's figures, in one batch. Never throws: a
 * call that succeeded must not fail because its record could not be written, so that is logged
 * and goes no further.
 */
export async function recordCall(
  given: D1Database,
  id: Integration,
  ms: number,
  failure: IntegrationFailure | null,
  at = now(),
): Promise<void> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  const figures = integrationFigures(id);
  const day = dayStart(at);
  // A kind from the list, whatever a caller passed: the column never holds free text.
  const kind = failure === null ? null : INTEGRATION_FAILURES.includes(failure) ? failure : "other";
  try {
    await db.batch([
      kind
        ? db
            .prepare(
              `INSERT INTO integration_state (id, last_failed_at, last_failure, failing_since)
               VALUES (?1, ?2, ?3, ?2)
               ON CONFLICT (id) DO UPDATE SET last_failed_at = excluded.last_failed_at,
                 last_failure = excluded.last_failure,
                 failing_since = COALESCE(integration_state.failing_since, excluded.failing_since)`,
            )
            .bind(id, at, kind)
        : db
            .prepare(
              `INSERT INTO integration_state (id, last_ok_at) VALUES (?1, ?2)
               ON CONFLICT (id) DO UPDATE SET last_ok_at = excluded.last_ok_at,
                 failing_since = NULL`,
            )
            .bind(id, at),
      db.prepare(ADD_SQL).bind(day, figures.calls, 1),
      ...(kind ? [db.prepare(ADD_SQL).bind(day, figures.failed, 1)] : []),
      ...(ms > 0 ? [db.prepare(ADD_SQL).bind(day, figures.ms, Math.round(ms))] : []),
    ]);
  } catch (error) {
    console.error(`Integrations: the record of a call to ${id} could not be written`, error);
  }
}

export interface Through<T> {
  /** The error thrown while the service is off, when the caller has one that says what waits. */
  off?: () => Error;
  /** The kind of failure an answer is, for a service that answers its failures and throws none. */
  failed?: (answer: T) => IntegrationFailure | null;
}

/**
 * One call to a service through its switch, timed and recorded. Off, the call is not made and an
 * `IntegrationOff` is thrown (or the caller's own error). An error of the call is recorded as a
 * failure and thrown on as it is.
 */
export async function through<T>(
  db: D1Database,
  id: Integration,
  call: () => Promise<T>,
  { off, failed }: Through<T> = {},
): Promise<T> {
  if (!(await integrationOn(db, id))) throw off ? off() : new IntegrationOff(id);
  const started = Date.now();
  let answer: T;
  try {
    answer = await call();
  } catch (error) {
    await recordCall(db, id, Date.now() - started, failureOf(error));
    throw error;
  }
  await recordCall(db, id, Date.now() - started, failed ? failed(answer) : null);
  return answer;
}
