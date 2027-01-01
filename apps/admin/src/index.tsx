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
import { Hono } from "hono";
import {
  finishSignIn,
  type PortalEnv,
  requireAdmin,
  SignedOut,
  signOut,
  startSignIn,
  toSignIn,
} from "./auth";
import { Door } from "./layout";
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

// No line of the log names a page or quotes a text (decision 1271).
cleanLogs();

export const app = new Hono<PortalEnv>();

app.use("*", secure);

app.onError((error, c) => {
  if (error instanceof SignedOut) return toSignIn(c);
  console.error("portal", error instanceof Error ? error.message : String(error));
  return c.text("Something went wrong. Nothing was changed.", 500);
});
app.notFound((c) => c.text("Not found.", 404));

app.get("/health", (c) =>
  c.json({ ok: true, service: "admin", environment: c.env.ENVIRONMENT, commit: c.env.COMMIT }),
);
app.get("/sign-in", startSignIn);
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
  return c.html(
    <Door title="Signed in" refresh="0;url=/">
      <p>Signed in as {done.admin.name}.</p>
      <p>
        <a class="button primary" href="/">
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
