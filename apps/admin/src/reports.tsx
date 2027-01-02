/**
 * The Reports pages (milestone 19, criterion 19; decisions 763 and 847): the pages members shared
 * with the admin to have a problem looked at, and one of them with what went wrong on it. A
 * shared page is the one thing of a library this portal shows, for thirty days or until its
 * member stops sharing it or deletes it. Opening one is written to the audit log, and its member
 * is shown when it was first opened.
 *
 * Everything here is text a member or a web page wrote. It is drawn as text: the saved copy is
 * never shown as a page, only handed out as a file.
 */
import {
  type PortalReport,
  type PortalReportDetail,
  REPORT_ANSWER_DAYS,
  REPORT_ANSWER_MAX,
  REPORT_ANSWER_WORDS,
  REPORT_ANSWERS,
  REPORT_DAYS,
  REPORT_TEXT_MAX,
  type StatStage,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { size } from "./format";
import { When } from "./layout";
import { MemberLink } from "./member-link";
import type { Typed } from "./route";
import { Sure } from "./sure";
import { STAGES } from "./words";
import { hasWritten, Written } from "./written";

const WHOLE = new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 });

/** Where the page is in the pipeline, as a chip. */
const Status: FC<{ status: string }> = ({ status }) =>
  status === "failed" ? (
    <span class="chip failed">Could not be read</span>
  ) : status === "ready" ? (
    <span class="chip ok">Read</span>
  ) : (
    <span class="chip">Being read</span>
  );

/** The file's ending for a saved copy's type; `bin` for one the app does not know. */
export function copyName(id: string, contentType: string): string {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const ending =
    type === "text/html"
      ? "html"
      : type === "application/pdf"
        ? "pdf"
        : type === "application/epub+zip"
          ? "epub"
          : type === "text/plain"
            ? "txt"
            : "bin";
  // The share's id and nothing of the page: a title in a file's name outlives the share.
  return `shared-page-${id.replace(/[^A-Za-z0-9_-]/g, "")}.${ending}`;
}

/** The newest reports the service lists at once (`listReports`). */
const MOST = 200;

/** A day, for the list: three whole times in a row leave no room for the page's name. The page
 *  of one report gives the times. */
const Day: FC<{ at: number }> = ({ at }) => (
  <time class="day" datetime={new Date(at).toISOString()}>
    {new Date(at).toISOString().slice(0, 10)}
  </time>
);

export const ReportsPage: FC<{ reports: PortalReport[] }> = ({ reports }) => (
  <>
    <header class="head">
      <div>
        <h1>Reports</h1>
        <p class="lede">
          Pages their members shared to have a problem looked at. A page is here for {REPORT_DAYS}{" "}
          days after it was shared, or until you answer it or its member stops sharing or deletes
          it. It is the one thing of a library this portal shows. Opening a page is written to the{" "}
          <a href="/audit">audit log</a>, and its member is shown when it was first opened.
        </p>
      </div>
    </header>
    {reports.length === 0 ? (
      <p class="muted">No page is shared now.</p>
    ) : (
      <section class="table-wrap" aria-label="Shared pages" tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Shared</th>
              <th scope="col">Member</th>
              <th scope="col">Page</th>
              <th scope="col">What is wrong</th>
              <th scope="col">State</th>
              <th scope="col">Until</th>
              <th scope="col">First opened</th>
            </tr>
          </thead>
          <tbody>
            {reports.map((report) => (
              <tr>
                <td>
                  <Day at={report.createdAt} />
                </td>
                <td>
                  <MemberLink {...report.member} />
                </td>
                <td class="shared-page">
                  <a href={`/reports/${encodeURIComponent(report.id)}`}>
                    {report.title?.trim() || report.url}
                  </a>
                </td>
                <td class="shared-note">
                  {report.note || <span class="muted">Nothing said</span>}
                </td>
                <td>
                  <Status status={report.status} />
                </td>
                <td>
                  <Day at={report.until} />
                </td>
                <td>
                  {report.openedAt === null ? (
                    <span class="muted">Not yet</span>
                  ) : (
                    <Day at={report.openedAt} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    )}
    {reports.length >= MOST ? (
      <p class="muted">Only the newest {MOST} shared pages are listed.</p>
    ) : null}
  </>
);

const METHOD = {
  client: "by the member's browser, as they saw the page",
  server: "by the app, from the page's address",
} as const;

export const ReportPage: FC<{ report: PortalReportDetail }> = ({ report }) => {
  // Only a web address is a link: whatever else an address may be, it is shown as text.
  const web = /^https?:\/\//i.test(report.url);
  return (
    <>
      <header class="head">
        <div>
          <p class="muted">
            <a class="alone" href="/reports">
              Reports
            </a>
          </p>
          <h1 class="shared-title">{report.title?.trim() || report.url}</h1>
          <p class="lede">
            Shared by <MemberLink {...report.member} />, <When at={report.createdAt} />, until{" "}
            <When at={report.until} />. Opening this page was written to the audit log.
          </p>
        </div>
      </header>

      <section class="card workload" aria-labelledby="said">
        <h2 id="said">What the member said</h2>
        {report.note ? (
          <p class="shared-note">{report.note}</p>
        ) : (
          <p class="muted">Nothing: the page was shared without a note.</p>
        )}
      </section>

      <section class="card workload" aria-labelledby="page">
        <h2 id="page">
          The page <Status status={report.status} />
        </h2>
        <dl class="facts">
          <dt>Address</dt>
          <dd>
            {web ? (
              <a class="address" href={report.url} rel="noopener noreferrer">
                {report.url}
              </a>
            ) : report.url.startsWith("upload:") ? (
              "A file the member uploaded"
            ) : (
              <span class="address">{report.url}</span>
            )}
          </dd>
          <dt>Kind</dt>
          <dd>{report.type}</dd>
          {report.itemError ? (
            <>
              <dt>Error</dt>
              <dd class="error">{report.itemError}</dd>
            </>
          ) : null}
        </dl>
      </section>

      <section class="card workload" aria-labelledby="stages">
        <h2 id="stages">What happened to it</h2>
        {report.stages.length === 0 ? (
          <p class="muted">No stage of the pipeline has a record for this page.</p>
        ) : (
          <section class="table-wrap" aria-label="Stages of the pipeline" tabindex={0}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Stage</th>
                  <th scope="col">State</th>
                  <th scope="col" class="num">
                    Tries
                  </th>
                  <th scope="col">Error</th>
                </tr>
              </thead>
              <tbody>
                {report.stages.map((stage) => (
                  <tr>
                    <th scope="row">{STAGES[stage.stage as StatStage]?.name ?? stage.stage}</th>
                    <td>
                      {stage.status === "failed" ? (
                        <span class="chip failed">Failed</span>
                      ) : stage.status === "done" ? (
                        <span class="chip ok">Done</span>
                      ) : (
                        <span class="chip">
                          {stage.status === "running" ? "Running" : "Waiting"}
                        </span>
                      )}
                    </td>
                    <td class="num">{WHOLE.format(stage.attempts)}</td>
                    <td class="change">{stage.error ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </section>

      <section class="card workload" aria-labelledby="copy">
        <h2 id="copy">The saved copy</h2>
        {report.copy ? (
          <>
            <p>
              Saved <When at={report.copy.savedAt} /> {METHOD[report.copy.method]}:{" "}
              {report.copy.contentType}, {size(report.copy.size)}.
            </p>
            <form method="post" action={`/reports/${encodeURIComponent(report.id)}/copy`}>
              <p class="muted">
                The copy is handed out as a file and never shown here as a page. The download is
                written to the audit log. Delete the file when the problem is found.
              </p>
              <button type="submit">Download the saved copy</button>
            </form>
          </>
        ) : (
          <p class="muted">No copy of this page was kept.</p>
        )}
      </section>

      <section class="card workload" aria-labelledby="text">
        <h2 id="text">The text as the reader shows it</h2>
        {report.extraction ? (
          <p class="muted">
            Read by {report.extraction.extractor} {report.extraction.version}, which scored it{" "}
            {report.extraction.quality.toFixed(2)}.
          </p>
        ) : null}
        {report.text === null ? (
          <p class="muted">No text was read from this page.</p>
        ) : (
          <>
            <section class="shared-text" aria-label="The text read from the page" tabindex={0}>
              <pre>{report.text}</pre>
            </section>
            {report.textCut ? (
              <p class="muted">
                Only the first {WHOLE.format(REPORT_TEXT_MAX)} characters are shown.
              </p>
            ) : null}
          </>
        )}
      </section>

      <Answer id={report.id} />
    </>
  );
};

/** What ends the share: an answer for its member. */
const Answer: FC<{ id: string }> = ({ id }) => (
  <section class="card workload" aria-labelledby="done">
    <h2 id="done">Done with this page</h2>
    <form method="post" action={`/reports/${encodeURIComponent(id)}/answer`}>
      <p>
        This ends the share now: you can no longer open the page here. Its member reads the answer
        on the page they reported, for {REPORT_ANSWER_DAYS} days.
      </p>
      <fieldset class="choices">
        <legend>What the member reads</legend>
        {REPORT_ANSWERS.map((answer) => (
          <label class="tick">
            <input type="radio" name="what" value={answer} required />{" "}
            <span>{REPORT_ANSWER_WORDS[answer]}</span>
          </label>
        ))}
      </fieldset>
      <label>
        In your own words (optional)
        <textarea name="words" rows={2} maxlength={REPORT_ANSWER_MAX} />
      </label>
      <Sure>End the share with this answer, which cannot be changed afterwards</Sure>
      <button type="submit" class="primary">
        Answer and end the share
      </button>
    </form>
  </section>
);

/** A share that is over, or an id that never was one. */
export const ReportGonePage: FC<{ message: string; typed?: Typed }> = ({ message, typed = {} }) => (
  <>
    <header class="head">
      <div>
        <h1>Reports</h1>
      </div>
    </header>
    <p class="notice">{message}</p>
    {hasWritten(typed) ? <Written typed={typed} /> : null}
    <p>
      <a class="alone" href="/reports">
        The pages that are shared now
      </a>
    </p>
  </>
);
