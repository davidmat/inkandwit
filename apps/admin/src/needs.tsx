/**
 * The top of the Overview (#745, decision 1550): one line for each thing that is wrong now or
 * waits for the admin, in fixed words, with the page that says more. What could not be read says
 * so on a line of its own, and the rest still stands.
 */
import { CAPACITY_NEAR, type JobName, type NearLimit, type PortalOverview } from "@library/schema";
import type { FC } from "hono/jsx";
import { EUROS } from "./format";
import { TROUBLES } from "./health";
import { When } from "./layout";
import { INTEGRATION_WORDS, JOBS } from "./words";

const PERCENT = new Intl.NumberFormat("en-IE", { style: "percent", maximumFractionDigits: 0 });
const WHOLE = new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 });

const LIMITS: Record<Exclude<NearLimit, "stores">, string> = {
  database: "The database is at",
  vectors: "The search index is at",
  members: "The number of members is at",
};

interface Line {
  /** Wrong, waiting, or not known. */
  kind: "wrong" | "waits" | "unknown";
  says: unknown;
  href: string;
  page: string;
}

/** Every line there is to say, what is wrong first. */
function lines({ now, dataRequests, openReports, waitingRequests }: PortalOverview): Line[] {
  const out: Line[] = [];
  const wrong = (says: unknown, href: string, page: string) =>
    out.push({ kind: "wrong", says, href, page });
  const waits = (says: unknown, href: string, page: string) =>
    out.push({ kind: "waits", says, href, page });
  const unknown = (says: string, href: string, page: string) =>
    out.push({ kind: "unknown", says, href, page });

  if (now.troubles === null)
    unknown(
      "The keeper did not answer, so what it finds wrong is not known.",
      "/app-health",
      "Health",
    );
  for (const { what, step } of now.troubles ?? [])
    if (what === "step")
      wrong(
        `${TROUBLES.step}: ${JOBS[step as JobName]?.name ?? step}.`,
        step && Object.hasOwn(JOBS, step) ? `/jobs#${step}` : "/jobs",
        "Background jobs",
      );
    else wrong(TROUBLES[what], "/app-health", "Health");

  if (now.letters === null)
    unknown("Whether failed work waits could not be read.", "/app-health#letters", "Health");
  else if (now.letters)
    wrong(
      now.letters === 1
        ? "1 piece of work failed for a whole day and is not tried again."
        : `${WHOLE.format(now.letters)} pieces of work failed for a whole day and are not tried again.`,
      "/app-health#letters",
      "Health",
    );

  if (now.failing === null)
    unknown("How the outside services answer could not be read.", "/integrations", "Integrations");
  for (const { id, since } of now.failing ?? [])
    wrong(
      <>
        {INTEGRATION_WORDS[id]?.name ?? id} fails at every call, the first time <When at={since} />.
      </>,
      `/integrations#${id}`,
      "Integrations",
    );

  if (now.spend === null)
    unknown("The month's spending could not be read.", "/fair-use", "Fair use");
  else {
    const { spentEur, ceilingEur } = now.spend;
    const month = `This month's spending is ${EUROS.format(spentEur)} of ${EUROS.format(ceilingEur)}`;
    if (spentEur >= ceilingEur)
      wrong(`${month}: every account is held as at its whole allowance.`, "/fair-use", "Fair use");
    else if (spentEur >= ceilingEur * CAPACITY_NEAR) wrong(`${month}.`, "/fair-use", "Fair use");
  }

  if (now.failedMoves === null)
    unknown("Whether a library's move failed could not be read.", "/stores", "Stores");
  else if (now.failedMoves)
    wrong(
      now.failedMoves === 1
        ? "The move of 1 library into its store failed."
        : `The moves of ${WHOLE.format(now.failedMoves)} libraries into their stores failed.`,
      "/stores",
      "Stores",
    );

  if (now.limits === null)
    unknown(
      "How near the platform's limits are could not be read.",
      "/statistics#capacity",
      "Statistics",
    );
  for (const { what, used, limit } of now.limits ?? [])
    wrong(
      what === "stores"
        ? `${WHOLE.format(used)} of ${WHOLE.format(limit)} stores ${used === 1 ? "is" : "are"} past ${PERCENT.format(CAPACITY_NEAR)} of what a store holds.`
        : `${LIMITS[what]} ${PERCENT.format(used / limit)} of its limit.`,
      "/statistics#capacity",
      "Statistics",
    );

  if (dataRequests === null)
    unknown(
      "Whether requests about personal data wait could not be read.",
      "/data-requests",
      "Data requests",
    );
  else if (dataRequests.waiting)
    (dataRequests.overdue ? wrong : waits)(
      `${dataRequests.waiting === 1 ? "1 request about personal data waits" : `${dataRequests.waiting} requests about personal data wait`} for your answer${dataRequests.overdue ? `, ${dataRequests.overdue} past the day it was due` : ""}.`,
      "/data-requests",
      "Data requests",
    );
  if (openReports === null)
    unknown("Whether pages are shared could not be read.", "/reports", "Reports");
  else if (openReports)
    waits(
      openReports === 1
        ? "1 page is shared to have a problem looked at."
        : `${openReports} pages are shared to have a problem looked at.`,
      "/reports",
      "Reports",
    );
  if (waitingRequests === null)
    unknown("Whether requests for an invitation wait could not be read.", "/requests", "Requests");
  else if (waitingRequests)
    waits(
      waitingRequests === 1
        ? "1 request for an invitation waits for your answer."
        : `${waitingRequests} requests for an invitation wait for your answer.`,
      "/requests",
      "Requests",
    );
  const order = { wrong: 0, unknown: 1, waits: 2 };
  return out.sort((a, b) => order[a.kind] - order[b.kind]);
}

const CHIPS = { wrong: "Wrong", unknown: "Not known", waits: "Waits" } as const;

export const Needs: FC<{ overview: PortalOverview }> = ({ overview }) => {
  // An API from before this block answers without it.
  if (!overview.now) return null;
  const all = lines(overview);
  const { lookedAt } = overview.now;
  return (
    <section class="card needs" aria-labelledby="needs">
      <h2 id="needs">{all.length ? "Needs you" : "All is well"}</h2>
      {all.length ? (
        <ul>
          {all.map(({ kind, says, href, page }) => (
            <li>
              <span class={kind === "wrong" ? "chip failed" : "chip"}>{CHIPS[kind]}</span>
              <span class="says">{says}</span>
              <a href={href}>{page}</a>
            </li>
          ))}
        </ul>
      ) : null}
      {lookedAt === null ? null : (
        <p class="muted">
          The keeper looked <When at={lookedAt} />.
        </p>
      )}
    </section>
  );
};
