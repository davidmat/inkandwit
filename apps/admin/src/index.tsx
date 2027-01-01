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

<<<<<<< HEAD
/** What the service answered, unless it refused the session. */
function need<T>(answer: Answer<T>): T {
  if (isRefused(answer)) throw new SignedOut();
  return answer;
}

function page(
  c: Context<PortalEnv>,
  title: string,
  current: Section,
  body: JSX.Element,
  options: { status?: 200 | 400 | 404 | 409 | 503; refresh?: number } = {},
) {
  const chrome: Chrome = {
    environment: c.env.ENVIRONMENT,
    admin: c.var.admin,
    webOrigin: c.env.WEB_ORIGIN,
    benchOrigin: c.env.BENCH_ORIGIN,
    current,
  };
  return c.html(
    <Layout
      title={title}
      chrome={chrome}
      {...(options.refresh ? { refresh: options.refresh } : {})}
    >
      {body}
    </Layout>,
    options.status ?? 200,
  );
}

app.get("/", async (c) => {
  const overview = need(await library(c.env).overview(c.var.token));
  return page(c, "Overview", "overview", <OverviewPage overview={overview} />);
});

/** The members page from the account at `from` on, and whatever the last form answered. */
async function membersPage(
  c: Context<PortalEnv>,
  from: number,
  /** What a form was refused with, and the status for it: 404 when it named no member. */
  refused?: { error: string; member?: string; status: 400 | 409 },
) {
  const members = need(await library(c.env).members(c.var.token, from));
  const ways = need(await library(c.env).ways(c.var.token));
  const known = !refused?.member || members.members.some((m) => m.id === refused.member);
  return page(
    c,
    "Members",
    "members",
    <MembersPage
      members={members}
      ways={ways}
      at={Date.now()}
      {...(refused ? { error: refused.error } : {})}
    />,
    refused ? { status: known ? refused.status : 404 } : {},
  );
}

app.get("/members", (c) => membersPage(c, start(c.req.query("from"))));

// How members sign in beside a passkey (decision 818).
app.post("/ways/google", async (c) => {
  const form = await c.req.parseBody();
  const from = start(form.from);
  const back = `${membersAt(from)}#ways`;
  // Only the form's own two values change anything.
  if (form.on !== "1" && form.on !== "0") return c.redirect(back, 303);
  const set = need(await library(c.env).setGoogle(c.var.token, form.on === "1"));
  if (!isFailed(set)) return c.redirect(back, 303);
  return membersPage(c, from, { error: set.error, status: 409 });
});

// The step before a removal: a page of its own, since the portal runs no script to ask with.
// The link says which page of accounts it was on, where the account is looked for.
app.get("/members/:id/remove", async (c) => {
  const from = start(c.req.query("from"));
  const members = need(await library(c.env).members(c.var.token, from));
  const member = members.members.find((m) => m.id === c.req.param("id"));
  if (!member || member.admin || member.state === "leaving") return c.notFound();
  return page(
    c,
    `Remove ${member.name}?`,
    "members",
    <RemoveMemberPage
      member={member}
      from={from}
      removalAt={Date.now() + REMOVAL_GRACE_DAYS * 86_400_000}
    />,
  );
});

// Each form says which page of accounts it was on, so the answer comes back to that page.
app.post("/members/:id/invites", async (c) => {
  const form = await c.req.parseBody();
  const from = start(form.from);
  const set = need(
    await library(c.env).setInvites(c.var.token, c.req.param("id"), Number(form.left)),
  );
  if (!isFailed(set)) return c.redirect(membersAt(from), 303);
  return membersPage(c, from, { error: set.error, member: c.req.param("id"), status: 400 });
});

app.post("/members/:id/:change", async (c) => {
  const change = c.req.param("change") as MemberChange;
  if (!MEMBER_CHANGES.includes(change)) return c.notFound();
  const from = start((await c.req.parseBody()).from);
  const done = need(await library(c.env).changeMember(c.var.token, change, c.req.param("id")));
  if (!isFailed(done)) return c.redirect(membersAt(from), 303);
  return membersPage(c, from, { error: done.error, member: c.req.param("id"), status: 409 });
});

/** A number box's value. An empty box is no number: `Number("")` would read it as zero. */
const amount = (value: unknown): number =>
  typeof value === "string" && value.trim() ? Number(value) : Number.NaN;

/** Where a page of accounts begins: a whole number that is not negative, and otherwise the start. */
const start = (value: unknown): number => {
  const from = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(from) ? from : 0;
};
const fairUseAt = (from: number) => (from ? `/fair-use?from=${from}` : "/fair-use");
const membersAt = (from: number) => (from ? `/members?from=${from}` : "/members");

/** The fair-use page from the account at `from` on, and whatever the last form answered. */
async function fairUsePage(
  c: Context<PortalEnv>,
  from: number,
  refused?: { error?: string; settingsError?: string; member?: string },
) {
  const fairUse = need(await library(c.env).fairUse(c.var.token, from));
  const known = !refused?.member || fairUse.members.some((m) => m.id === refused.member);
  const { member: _member, ...shown } = refused ?? {};
  return page(
    c,
    "Fair use",
    "fair-use",
    <FairUsePage fairUse={fairUse} {...shown} />,
    refused ? { status: known ? 400 : 404 } : {},
  );
}

app.get("/fair-use", (c) => fairUsePage(c, start(c.req.query("from"))));

app.post("/fair-use", async (c) => {
  const form = await c.req.parseBody();
  const set = need(
    await library(c.env).setFairUse(c.var.token, {
      newMemberAllowanceEur: amount(form.newMemberAllowanceEur),
      ceilingEur: amount(form.ceilingEur),
      dailySaves: amount(form.dailySaves),
      dailyXPosts: amount(form.dailyXPosts),
      storageGb: amount(form.storageGb),
    }),
  );
  if (isFailed(set)) return fairUsePage(c, 0, { settingsError: set.error });
  return c.redirect("/fair-use#settings", 303);
});

// The form says which page of accounts it was on, so the answer comes back to that page.
app.post("/fair-use/:id/allowance", async (c) => {
  const form = await c.req.parseBody();
  const from = start(form.from);
  const set = need(
    await library(c.env).setAllowance(c.var.token, c.req.param("id"), amount(form.eur)),
  );
  if (!isFailed(set)) return c.redirect(fairUseAt(from), 303);
  return fairUsePage(c, from, { error: set.error, member: c.req.param("id") });
});

// Statistics (decision 843): one of the page's own periods, thirty days when none is named.
app.get("/statistics", async (c) => {
  const asked = Number(c.req.query("days"));
  const days = STAT_PERIODS.find((period) => period === asked) ?? 30;
  const statistics = need(await library(c.env).statistics(c.var.token, days));
  return page(
    c,
    "Statistics",
    "statistics",
    <StatisticsPage statistics={statistics} days={days} />,
  );
});

// What the keeper knows (decision 1079), and the work the queue gave up on (decision 1082).
// `/health` is this Worker's own, for the deploy's check.
const healthPage = async (c: Context<PortalEnv>, error?: string) => {
  const [health, letters] = await Promise.all([
    library(c.env).health(c.var.token).then(need),
    library(c.env).letters(c.var.token).then(need),
  ]);
  return page(
    c,
    "Health",
    "health",
    <HealthPage health={health} letters={letters} error={error} environment={c.env.ENVIRONMENT} />,
    { status: error ? 404 : isFailed(health) ? 503 : 200 },
  );
};
app.get("/app-health", (c) => healthPage(c));

app.post("/letters/:kind/:answer{resend|drop}", async (c) => {
  const api = library(c.env);
  const { kind, answer } = c.req.param();
  const done = need(
    answer === "resend"
      ? await api.resendLetters(c.var.token, kind)
      : await api.dropLetters(c.var.token, kind),
  );
  return isFailed(done) ? healthPage(c, done.error) : c.redirect("/app-health#letters", 303);
});

// Integrations (decision 844): each outside service with its switch, state and figures.
app.get("/integrations", async (c) => {
  const integrations = need(await library(c.env).integrations(c.var.token));
  return page(c, "Integrations", "integrations", <IntegrationsPage integrations={integrations} />);
});

app.post("/integrations/:id", async (c) => {
  const id = c.req.param("id");
  const form = await c.req.parseBody();
  // Only the form's own two values change anything.
  if (form.on !== "1" && form.on !== "0") return c.redirect("/integrations", 303);
  const set = need(await library(c.env).setIntegration(c.var.token, id, form.on === "1"));
  if (!isFailed(set)) return c.redirect(`/integrations#${encodeURIComponent(id)}`, 303);
  const integrations = need(await library(c.env).integrations(c.var.token));
  return page(
    c,
    "Integrations",
    "integrations",
    <IntegrationsPage integrations={integrations} error={{ id, message: set.error }} />,
    { status: 404 },
  );
});

// Reports (decisions 763 and 847): the pages members shared to have a problem looked at.
app.get("/reports", async (c) => {
  const reports = need(await library(c.env).reports(c.var.token));
  return page(c, "Reports", "reports", <ReportsPage reports={reports} />);
});

app.get("/reports/:id", async (c) => {
  const report = need(await library(c.env).report(c.var.token, c.req.param("id")));
  if (isFailed(report))
    return page(c, "Reports", "reports", <ReportGonePage message={report.error} />, {
      status: 404,
    });
  return page(
    c,
    report.title?.trim() || "A shared page",
    "reports",
    <ReportPage report={report} />,
  );
});

// The saved copy, as a file: a member's page is never drawn on the portal's own address. Asked
// for with a form, so that only the portal's own page can start the download and its record.
app.post("/reports/:id/copy", async (c) => {
  const id = c.req.param("id");
  const copy = need(await library(c.env).reportCopy(c.var.token, id));
  if (isFailed(copy))
    return page(c, "Reports", "reports", <ReportGonePage message={copy.error} />, {
      status: 404,
    });
  return c.body(copy.bytes, 200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${copyName(id, copy.contentType)}"`,
  });
});

// What members asked about their data (decision 966), and the answer to one.
app.get("/data-requests", async (c) => {
  const requests = need(await library(c.env).dataRequests(c.var.token));
  return page(c, "Data requests", "data-requests", <DataRequestsPage requests={requests} />);
});

app.post("/data-requests/:id/answer", async (c) => {
  const { answer } = await c.req.parseBody();
  const done = need(
    await library(c.env).answerDataRequest(
      c.var.token,
      c.req.param("id"),
      typeof answer === "string" ? answer : "",
    ),
  );
  if (!isFailed(done)) return c.redirect("/data-requests", 303);
  const requests = need(await library(c.env).dataRequests(c.var.token));
  return page(
    c,
    "Data requests",
    "data-requests",
    <DataRequestsPage requests={requests} error={done.error} />,
    { status: 409 },
  );
});

/** The invites page with what it needs, and whatever the last form answered. */
async function invitesPage(
  c: Context<PortalEnv>,
  extra: { created?: CreatedInvite; error?: string; limitsError?: string; status?: 400 | 409 } = {},
) {
  const { invites } = need(await library(c.env).invites(c.var.token));
  const limits = need(await library(c.env).limits(c.var.token));
  const { status, ...shown } = extra;
  return page(
    c,
    "Invites",
    "invites",
    <InvitesPage invites={invites} limits={limits} at={Date.now()} {...shown} />,
    status ? { status } : {},
  );
}

app.get("/invites", (c) => invitesPage(c));

app.post("/invites", async (c) => {
  const form = await c.req.parseBody();
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const [email, note] = [text(form.email), text(form.note)];
  // The portal invites by address: a link with no address is not made here.
  if (!email) return invitesPage(c, { error: "Give the e-mail address to invite.", status: 400 });
  const created = need(
    await library(c.env).createInvite(c.var.token, { email, ...(note ? { note } : {}) }),
  );
  if (!isFailed(created)) return invitesPage(c, { created });
  // A link that was not e-mailed exists in this answer only, so it is shown here and not after a
  // redirect.
  return created.error === "invalid invite"
    ? invitesPage(c, {
        error: "That is not an e-mail address, or the note has more than 200 characters.",
        status: 400,
      })
    : invitesPage(c, { error: created.error, status: 409 });
});

app.post("/invites/limits", async (c) => {
  const form = await c.req.parseBody();
  const set = need(
    await library(c.env).setLimits(c.var.token, {
      memberCeiling: Number(form.memberCeiling),
      newMemberInvites: Number(form.newMemberInvites),
    }),
  );
  if (isFailed(set)) return invitesPage(c, { limitsError: set.error, status: 400 });
  return c.redirect("/invites#limits", 303);
});

app.post("/invites/:id/revoke", async (c) => {
  const found = need(await library(c.env).revokeInvite(c.var.token, c.req.param("id")));
  if (!isFailed(found)) return c.redirect("/invites", 303);
  return invitesPage(c, { error: found.error, status: 409 });
});

/** The requests page with what it needs, and whatever the last form answered. */
async function requestsPage(
  c: Context<PortalEnv>,
  extra: { created?: CreatedInvite; error?: string; status?: 404 | 409 } = {},
) {
  const requests = need(await library(c.env).requests(c.var.token));
  const { status, ...shown } = extra;
  return page(
    c,
    "Requests",
    "requests",
    <RequestsPage requests={requests} {...shown} />,
    status ? { status } : {},
  );
}

app.get("/requests", (c) => requestsPage(c));

app.post("/requests/open", async (c) => {
  const form = await c.req.parseBody();
  // Only the form's own two values change anything: a post without one neither opens nor closes.
  if (form.open === "1" || form.open === "0")
    need(await library(c.env).setRequestsOpen(c.var.token, form.open === "1"));
  return c.redirect("/requests#form", 303);
});

app.post("/requests/:id/:answer", async (c) => {
  const [id, answer] = [c.req.param("id"), c.req.param("answer")];
  if (answer !== "approve" && answer !== "decline") return c.notFound();
  // A request that is in the list was refused for what it is; one that is not is gone.
  const refused = async (error: string) => {
    const { waiting } = need(await library(c.env).requests(c.var.token));
    return requestsPage(c, { error, status: waiting.some((r) => r.id === id) ? 409 : 404 });
  };
  if (answer === "decline") {
    const done = need(await library(c.env).declineRequest(c.var.token, id));
    return isFailed(done) ? refused(done.error) : c.redirect("/requests", 303);
  }
  const created = need(await library(c.env).approveRequest(c.var.token, id));
  // A link that was not e-mailed exists in this answer only, so it is shown here and not after a
  // redirect.
  return isFailed(created) ? refused(created.error) : requestsPage(c, { created });
});

// Shared work (decision 999): what is kept once for everybody, and removal by address.
app.get("/shared-work", async (c) =>
  page(
    c,
    "Shared work",
    "shared",
    <SharedPage shared={need(await library(c.env).sharedWork(c.var.token))} />,
  ),
);

app.post("/shared-work", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  // Only the form's own two values change anything.
  if (form.removed !== "1" && form.removed !== "0") return c.redirect("/shared-work", 303);
  const removed = form.removed === "1";
  const done = need(await api.setSharedRemoved(c.var.token, String(form.address ?? ""), removed));
  const shared = need(await api.sharedWork(c.var.token));
  // Answered on the page itself: the address is in no link and no log.
  const said = isFailed(done)
    ? { error: done.error }
    : {
        done: removed
          ? `${done.removed === 1 ? "1 piece of work was" : `${done.removed} pieces of work were`} removed. Nothing is kept for that address from now on.`
          : "Work for that address is shared again from now on.",
      };
  return page(c, "Shared work", "shared", <SharedPage shared={shared} {...said} />, {
    status: isFailed(done) ? 400 : 200,
  });
});

// The removals told again, after shared work's own database was lost (decision 1512).
app.post("/shared-work/repeat", async (c) => {
  const api = library(c.env);
  const done = need(await api.repeatSharedRemovals(c.var.token));
  const shared = need(await api.sharedWork(c.var.token));
  const said = isFailed(done)
    ? { error: done.error }
    : {
        done: `Shared work was told ${done.told === 1 ? "1 removed address" : `${done.told} removed addresses`}. Nothing is kept for ${done.told === 1 ? "it" : "them"}.`,
      };
  return page(c, "Shared work", "shared", <SharedPage shared={shared} {...said} />, {
    status: isFailed(done) ? 400 : 200,
  });
});

// Where the libraries live, and the asking for moves into stores (decision 1164).
app.get("/stores", async (c) => {
  const stores = need(await library(c.env).stores(c.var.token));
  return page(c, "Stores", "stores", <StoresPage stores={stores} />, {
    // A move is the queue's work: the page looks again while one is under way.
    ...(stores.open ? { refresh: 10 } : {}),
  });
});

app.post("/stores/move", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  // Only the form's own two values ask for anything.
  const who = MOVES_ASKED.find((value) => value === form.who);
  if (!who) return c.redirect("/stores", 303);
  const asked = need(await api.askMoves(c.var.token, who));
  if (!isFailed(asked) && asked.asked > 0) return c.redirect("/stores", 303);
  const stores = need(await api.stores(c.var.token));
  const said = isFailed(asked)
    ? { error: asked.error }
    : { done: "Nothing was asked for: no library waits to be moved." };
  return page(c, "Stores", "stores", <StoresPage stores={stores} {...said} />, {
    status: isFailed(asked) ? 409 : 200,
  });
});

// Whether anybody can make an account without an invitation (decision 1254).
app.get("/sign-up", async (c) =>
  page(
    c,
    "Sign-up",
    "sign-up",
    <SignUpPage signUp={need(await library(c.env).signUp(c.var.token))} />,
  ),
);

app.post("/sign-up", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  const set = need(
    await api.setSignUp(c.var.token, {
      open: form.open === "1",
      ceiling: amount(form.ceiling),
      aDay: amount(form.aDay),
      allowanceEur: amount(form.allowanceEur),
    }),
  );
  if (!isFailed(set)) return c.redirect("/sign-up", 303);
  const signUp = need(await api.signUp(c.var.token));
  return page(c, "Sign-up", "sign-up", <SignUpPage signUp={signUp} error={set.error} />, {
    status: 400,
  });
});

// The versions of the iPhone app in use, and the oldest one served (decision 1391).
app.get("/iphone-app", async (c) =>
  page(
    c,
    "iPhone app",
    "iphone-app",
    <AppVersionsPage app={need(await library(c.env).appVersions(c.var.token))} />,
  ),
);

app.post("/iphone-app", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  const set = need(await api.setOldestApp(c.var.token, String(form.oldest ?? "")));
  if (!isFailed(set)) return c.redirect("/iphone-app", 303);
  const versions = need(await api.appVersions(c.var.token));
  return page(c, "iPhone app", "iphone-app", <AppVersionsPage app={versions} error={set.error} />, {
    status: 400,
  });
});

// The way in for whoever reviews the iPhone app at Apple (decision 1252).
app.get("/app-review", async (c) =>
  page(
    c,
    "App review",
    "app-review",
    <AppReviewPage review={need(await library(c.env).review(c.var.token))} />,
  ),
);

app.post("/app-review", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  // Only the form's own two values do anything.
  if (form.what !== "open" && form.what !== "close") return c.redirect("/app-review", 303);
  if (form.what === "close") {
    const closed = need(await api.closeReview(c.var.token));
    if (!isFailed(closed)) return c.redirect("/app-review", 303);
    const review = need(await api.review(c.var.token));
    return page(
      c,
      "App review",
      "app-review",
      <AppReviewPage review={review} error={closed.error} />,
      { status: 409 },
    );
  }
  // The password is in this one answer and in no address, and is never shown again.
  const opened = need(await api.openReview(c.var.token));
  const review = need(await api.review(c.var.token));
  return page(
    c,
    "App review",
    "app-review",
    <AppReviewPage
      review={review}
      {...(isFailed(opened) ? { error: opened.error } : { opened })}
    />,
    { status: isFailed(opened) ? 409 : 200 },
  );
});

// Feeds made from pages that have none (issue #154, decision 1012).
app.get("/feeds", async (c) =>
  page(c, "Feeds", "feeds", <FeedsPage feeds={need(await library(c.env).feeds(c.var.token))} />),
);

/** One feed's page, with what was tried on it; the list, with a word, when it is gone. */
async function feedPage(c: Context<PortalEnv>, trial?: Trial) {
  const feed = need(await library(c.env).feed(c.var.token, c.req.param("id") ?? ""));
  if (isFailed(feed))
    return page(
      c,
      "Feeds",
      "feeds",
      <>
        <p class="notice">{feed.error}</p>
        <p>
          <a href="/feeds">All feeds</a>
        </p>
      </>,
      { status: 404 },
    );
  return page(
    c,
    feed.title,
    "feeds",
    <FeedPage feed={feed} {...(trial ? { trial } : {})} />,
    trial?.error ? { status: 400 } : {},
  );
}

/** The recipe form's values. An empty field is a part the page does not have. */
function recipeForm(form: Record<string, unknown>): { title: string; recipe: FeedRecipe } {
  const field = (name: string) => (typeof form[name] === "string" ? form[name].trim() : "");
  return {
    title: field("title"),
    recipe: {
      entry: field("entry"),
      link: field("link") || null,
      title: field("title-selector") || null,
      date: field("date") || null,
      summary: field("summary") || null,
    },
  };
}

app.get("/feeds/:id", (c) => feedPage(c));

app.post("/feeds/:id/preview", async (c) => {
  const tried = recipeForm(await c.req.parseBody());
  const preview = need(
    await library(c.env).previewFeed(c.var.token, c.req.param("id"), tried.recipe),
  );
  return feedPage(c, {
    ...tried,
    ...(isFailed(preview) ? { error: preview.error } : { preview }),
  });
});

app.post("/feeds/:id/repair", async (c) => {
  const id = c.req.param("id");
  const feed = need(await library(c.env).feed(c.var.token, id));
  if (isFailed(feed)) return feedPage(c);
  const repaired = need(await library(c.env).repairFeed(c.var.token, id));
  return feedPage(c, {
    title: feed.title,
    ...(isFailed(repaired)
      ? { recipe: feed.recipe, error: repaired.error }
      : { ...repaired, repaired: true }),
  });
});

app.post("/feeds/:id/run", async (c) => {
  const id = c.req.param("id");
  const done = need(await library(c.env).runFeed(c.var.token, id));
  return isFailed(done) ? feedPage(c) : c.redirect(`/feeds/${encodeURIComponent(id)}`, 303);
});

app.post("/feeds/:id/pause", async (c) => {
  const id = c.req.param("id");
  const form = await c.req.parseBody();
  // Only the form's own two values change anything.
  if (form.paused === "1" || form.paused === "0") {
    const done = need(await library(c.env).setFeedPaused(c.var.token, id, form.paused === "1"));
    if (isFailed(done)) return feedPage(c);
  }
  return c.redirect(`/feeds/${encodeURIComponent(id)}`, 303);
});

app.post("/feeds/:id/delete", async (c) => {
  const id = c.req.param("id");
  if ((await c.req.parseBody()).sure !== "1")
    return c.redirect(`/feeds/${encodeURIComponent(id)}`, 303);
  const done = need(await library(c.env).removeFeed(c.var.token, id));
  return isFailed(done) ? feedPage(c) : c.redirect("/feeds", 303);
});

app.post("/feeds/:id", async (c) => {
  const id = c.req.param("id");
  const wanted = recipeForm(await c.req.parseBody());
  const done = need(await library(c.env).changeFeed(c.var.token, id, wanted));
  return isFailed(done)
    ? feedPage(c, { ...wanted, error: done.error })
    : c.redirect(`/feeds/${encodeURIComponent(id)}`, 303);
});

const isWorkload = (name: string): name is AiWorkload =>
  (AI_WORKLOADS as readonly string[]).includes(name);

async function models(
  c: Context<PortalEnv>,
  extra: { error?: { workload: string; message: string }; trial?: WebSearchTrial } = {},
) {
  const settings = need(await library(c.env).models(c.var.token));
  return page(c, "Models", "models", <ModelsPage settings={settings} {...extra} />, {
    status: extra.error ? 400 : 200,
    // While every library is re-embedded, the count on the page keeps up.
    ...(settings.reembed?.running && !extra.error && !extra.trial ? { refresh: 10 } : {}),
  });
}

app.get("/models", (c) => models(c));

app.post("/models/websearch/try", async (c) => {
  const form = await c.req.parseBody();
  const trial = need(
    await library(c.env).tryWebSearch(
      c.var.token,
      typeof form.query === "string" ? form.query : "",
    ),
  );
  // A search that failed is a trial too, with the provider's own words; only a query that could
  // not be sent has no provider.
  return "provider" in trial
    ? models(c, { trial })
    : models(c, { error: { workload: "websearch", message: trial.error } });
});

app.post("/models/embed/reembed", async (c) => {
  need(await library(c.env).restartReembed(c.var.token));
  return c.redirect("/models#embed", 303);
});

app.post("/models/:workload/reset", async (c) => {
  const workload = c.req.param("workload");
  if (!isWorkload(workload)) return c.notFound();
  const done = need(await library(c.env).resetModel(c.var.token, workload));
  if (isFailed(done)) return models(c, { error: { workload, message: done.error } });
  return c.redirect(`/models#${workload}`, 303);
});

app.post("/models/:workload", async (c) => {
  const workload = c.req.param("workload");
  if (!isWorkload(workload)) return c.notFound();
  const settings = need(await library(c.env).models(c.var.token));
  const state = settings.workloads.find((w) => w.workload === workload);
  if (!state) return c.notFound();
  const setting = settingFromForm(
    await c.req.parseBody(),
    state.current,
    settings.catalogue,
    settings.embedDimensions,
  );
  if ("error" in setting) return models(c, { error: { workload, message: setting.error } });
  const done = need(await library(c.env).setModel(c.var.token, workload, setting));
  if (isFailed(done))
    return models(c, {
      error: { workload, message: `That could not be used: ${done.error}.` },
    });
  return c.redirect(`/models#${workload}`, 303);
});

app.get("/jobs", async (c) => {
  const jobs = need(await library(c.env).jobs(c.var.token));
  return page(c, "Background jobs", "jobs", <JobsPage jobs={jobs} />, {
    // A run asked for here is done by the queue: the page looks again until it has finished.
    ...(jobs.some((job) => job.active) ? { refresh: 5 } : {}),
  });
});

app.post("/jobs/:job/run", async (c) => {
  const job = c.req.param("job");
  const started = need(await library(c.env).runJob(c.var.token, job));
  if (!isFailed(started)) return c.redirect(`/jobs#${encodeURIComponent(job)}`, 303);
  const jobs = need(await library(c.env).jobs(c.var.token));
  const known = jobs.some((state) => state.job === job);
  return page(
    c,
    "Background jobs",
    "jobs",
    <JobsPage jobs={jobs} error={{ job, message: started.error }} />,
    { status: known ? 503 : 404 },
  );
});

app.get("/audit", async (c) => {
  const before = c.req.query("before");
  const log = need(await library(c.env).audit(c.var.token, before));
  return page(c, "Audit log", "audit", <AuditPage page={log} first={!before} />);
});

// A reading with Cloudflare's own tools, which the portal cannot see: the admin writes it down
// (decisions 763 and 849). The service takes the form's own values and nothing else.
app.post("/audit/outside", async (c) => {
  const form = await c.req.parseBody();
  const recorded = need(
    await library(c.env).recordOutsideRead(
      c.var.token,
      String(form.reason ?? "") as OutsideReason,
      String(form.store ?? "") as OutsideStore,
    ),
  );
  if (!isFailed(recorded)) return c.redirect("/audit", 303);
  const log = need(await library(c.env).audit(c.var.token));
  return page(c, "Audit log", "audit", <AuditPage page={log} first error={recorded.error} />, {
    status: 400,
  });
});
=======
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
>>>>>>> origin/main

export default app;
