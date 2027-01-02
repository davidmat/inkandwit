/**
 * The admin portal's Worker (docs/admin-portal.md; decision 762): a site for admins only, on its
 * own address, where members, invites, models, background jobs and the audit log are managed. It
 * holds no data and no session: everything is asked of the API Worker's `AdminService`, which
 * checks the session and the admin role on every call.
 *
 * Here are the checks before every route, the sign-in and one line for each area; an area's routes
 * are in `routes/` and its page in a file beside this one.
 */
import { cleanLogs } from "@library/schema/logs";
import type { Context } from "hono";
import { Hono } from "hono";
import type { JSX } from "hono/jsx/jsx-runtime";
import {
  finishSignIn,
  forgetSession,
  type PortalEnv,
  requireAdmin,
  SignedOut,
  signOut,
  startSignIn,
  toSignIn,
} from "./auth";
import { Door } from "./layout";
import { page, typedIn } from "./route";
import { routes as appVersions } from "./routes/app-versions";
import { routes as audit } from "./routes/audit";
import { routes as dataRequests } from "./routes/data-requests";
import { routes as fairUse } from "./routes/fair-use";
import { routes as feeds } from "./routes/feeds";
import { routes as health } from "./routes/health";
import { routes as integrations } from "./routes/integrations";
import { routes as invites } from "./routes/invites";
import { routes as jobs } from "./routes/jobs";
import { routes as members } from "./routes/members";
import { routes as messages } from "./routes/messages";
import { routes as models } from "./routes/models";
import { routes as overview } from "./routes/overview";
import { routes as reports } from "./routes/reports";
import { routes as requests } from "./routes/requests";
import { routes as review } from "./routes/review";
import { routes as shared } from "./routes/shared";
import { routes as signUp } from "./routes/sign-up";
import { routes as statistics } from "./routes/statistics";
import { routes as stores } from "./routes/stores";
import { secure } from "./security";
import { wayBack } from "./way-back";
import { hasWritten, Written } from "./written";

// No line of the log names a page or quotes a text (decision 1271).
cleanLogs();

export const app = new Hono<PortalEnv>();

app.use("*", secure);

/**
 * A page that is not one of an area's: in the portal's frame when there is a session, and as a
 * plain page with the same words when there is none.
 */
function loosePage(c: Context<PortalEnv>, title: string, status: 404 | 500, body: JSX.Element) {
  // Read as possibly unset: an error can come before the session was looked up.
  const admin = c.var.admin as PortalEnv["Variables"]["admin"] | undefined;
  const back = (
    <p>
      <a class="button primary" href="/">
        Go to the Overview
      </a>
    </p>
  );
  return admin
    ? page(
        c,
        title,
        null,
        <>
          <header class="head">
            <h1>{title}</h1>
          </header>
          {body}
          {back}
        </>,
        { status },
      )
    : c.html(
        <Door title={title}>
          {body}
          {back}
        </Door>,
        status,
      );
}

/** The portal's own addresses that are no page to come back to. */
const DOOR = ["/health", "/sign-in", "/auth", "/signed-out"];
/** The page an address names, if it is one a person can be sent to after signing in. */
const backTo = (to: string | undefined) =>
  wayBack(
    to,
    app.routes.flatMap(({ method, path }) =>
      method === "GET" && !path.includes("*") && !DOOR.includes(path) ? [path] : [],
    ),
  );

/** A form sent without a session: what was typed is in this answer, to copy, and kept nowhere. */
async function formWithoutSession(c: Context<PortalEnv>) {
  // A body that is no form is answered with the same page: there is nothing to show of it.
  const typed = await typedIn(c).catch(() => ({}));
  // Set when the session was there at the start of this request.
  const admin = c.var.admin as PortalEnv["Variables"]["admin"] | undefined;
  return c.html(
    <Door title="Your session has ended">
      <p role="status">
        {admin
          ? "It ended while your form was being taken: look at the page again before you send it once more."
          : "Nothing was sent or changed."}{" "}
        A session of the portal lasts twelve hours, and ends when its account is no longer an
        admin's.
      </p>
      <p>
        <a class="button primary" href="/sign-in" target="_blank" rel="noopener">
          Sign in again, in a new tab
        </a>
      </p>
      {hasWritten(typed) ? (
        <>
          <h2>What you typed</h2>
          <p class="muted">
            It is on this page alone and is kept nowhere. Sign in, then copy it into the form again.
          </p>
          <Written typed={typed} />
        </>
      ) : null}
    </Door>,
    401,
  );
}

app.onError((error, c) => {
  if (error instanceof SignedOut) {
    forgetSession(c);
    const { pathname, search } = new URL(c.req.url);
    return c.req.method === "POST"
      ? formWithoutSession(c)
      : toSignIn(c, backTo(`${pathname}${search}`));
  }
  console.error("portal", error instanceof Error ? error.message : String(error));
  return loosePage(
    c,
    "Something went wrong",
    500,
    <p role="alert">
      Look at the page again before you try once more: a change you asked for may have been made.
    </p>,
  );
});
app.notFound((c) =>
  loosePage(
    c,
    "Nothing here",
    404,
    <p>There is no page at this address, or what it was about is gone.</p>,
  ),
);

app.get("/health", (c) =>
  c.json({ ok: true, service: "admin", environment: c.env.ENVIRONMENT, commit: c.env.COMMIT }),
);
app.get("/sign-in", (c) => startSignIn(c, backTo(c.req.query("to"))));
app.get("/auth", async (c) => {
  const done = await finishSignIn(c);
  if ("refused" in done)
    return c.html(
      <Door title="Not signed in">
        <p>{done.refused}</p>
        <p>
          <a class="button primary" href="/sign-in">
            Sign in again
          </a>
        </p>
      </Door>,
      403,
    );
  // A page, not a redirect: the session cookie is sent only on requests that start from the
  // portal's own pages, and this one is the first.
  const back = backTo(done.back) ?? "/";
  return c.html(
    <Door title="Signed in" refresh={`0;url=${back}`}>
      <p>Signed in as {done.admin.name}.</p>
      <p>
        <a class="button primary" href={back}>
          Open the portal
        </a>
      </p>
    </Door>,
  );
});
app.get("/signed-out", (c) =>
  c.html(
    <Door title="Signed out">
      <p>The portal's session has ended. Your library's session is not affected.</p>
      <p>
        <a class="button primary" href="/sign-in">
          Sign in again
        </a>
      </p>
    </Door>,
  ),
);

app.use("*", requireAdmin);
app.post("/sign-out", signOut);

app.route("/", overview);
app.route("/", members);
app.route("/", fairUse);
app.route("/", statistics);
app.route("/", health);
app.route("/", integrations);
app.route("/", messages);
app.route("/", reports);
app.route("/", dataRequests);
app.route("/", invites);
app.route("/", requests);
app.route("/", shared);
app.route("/", stores);
app.route("/", signUp);
app.route("/", appVersions);
app.route("/", review);
app.route("/", feeds);
app.route("/", models);
app.route("/", jobs);
app.route("/", audit);

export default app;
