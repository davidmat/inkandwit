/**
 * The frame of every page of the portal and the pieces the pages share (docs/admin-portal.md):
 * server-rendered Hono JSX in the Riso design system, with no client script. Everything shown
 * comes from `AdminService`, which returns accounts, settings and counts, never a word from a
 * library (decision 763). A page is in the file of its area, and the routes that answer with it
 * are in `routes/`, under the same area's name.
 */
import type { PortalAdmin } from "@library/schema";
import type { Child, FC } from "hono/jsx";

export type Section =
  | "overview"
  | "members"
  | "invites"
  | "requests"
  | "messages"
  | "reports"
  | "data-requests"
  | "fair-use"
  | "statistics"
  | "health"
  | "integrations"
  | "feeds"
  | "shared"
  | "stores"
  | "app-review"
  | "sign-up"
  | "iphone-app"
  | "models"
  | "jobs"
  | "audit";

export interface Chrome {
  environment: string;
  admin: PortalAdmin;
  webOrigin: string;
  benchOrigin: string;
  current: Section | null;
}

/** A time as the page shows it. The pages run no script, so every time is UTC and says so. */
export const When: FC<{ at: number | null }> = ({ at }) =>
  at === null ? (
    <>–</>
  ) : (
    <time datetime={new Date(at).toISOString()}>
      {new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC
    </time>
  );

/** A day as the pages show it: a removal happens on a day, not at a minute. */
export const Day: FC<{ at: number }> = ({ at }) => (
  <time datetime={new Date(at).toISOString()}>{new Date(at).toISOString().slice(0, 10)}</time>
);

const Head: FC<{ title: string; refresh?: number | string }> = ({ title, refresh }) => (
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    {refresh ? <meta http-equiv="refresh" content={String(refresh)} /> : null}
    <title>{title} · Admin portal · Ink &amp; Wit</title>
    <link rel="stylesheet" href="/admin.css" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  </head>
);

export const Layout: FC<{
  title: string;
  chrome: Chrome;
  refresh?: number;
  /** What the change before this page did (`done.ts`). */
  done?: string | null;
  children?: Child;
}> = ({ title, chrome, refresh, done, children }) => {
  const nav = (href: string, label: string, key: Section) => (
    <a href={href} aria-current={chrome.current === key ? "page" : undefined}>
      {label}
    </a>
  );
  return (
    <html lang="en">
      <Head title={title} {...(refresh ? { refresh } : {})} />
      <body>
        <div class="shell">
          <nav class="side" aria-label="Admin portal">
            <div class="brand">Ink &amp; Wit</div>
            <div class="sub">Admin portal · {chrome.environment}</div>
            {nav("/", "Overview", "overview")}
            {nav("/members", "Members", "members")}
            {nav("/invites", "Invites", "invites")}
            {nav("/requests", "Requests", "requests")}
            {nav("/sign-up", "Sign-up", "sign-up")}
            {nav("/iphone-app", "iPhone app", "iphone-app")}
            {nav("/app-review", "App review", "app-review")}
            {nav("/messages", "Messages", "messages")}
            {nav("/reports", "Reports", "reports")}
            {nav("/data-requests", "Data requests", "data-requests")}
            {nav("/fair-use", "Fair use", "fair-use")}
            {nav("/statistics", "Statistics", "statistics")}
            {nav("/app-health", "Health", "health")}
            {nav("/models", "Models", "models")}
            {nav("/integrations", "Integrations", "integrations")}
            {nav("/feeds", "Feeds", "feeds")}
            {nav("/shared-work", "Shared work", "shared")}
            {nav("/stores", "Stores", "stores")}
            {nav("/jobs", "Background jobs", "jobs")}
            {nav("/audit", "Audit log", "audit")}
            <div class="who">
              Signed in as
              <b>{chrome.admin.name}</b>
            </div>
            <a href={chrome.benchOrigin}>Model test bench</a>
            <a href={chrome.webOrigin}>Back to the app</a>
            <form method="post" action="/sign-out">
              <button type="submit">Sign out</button>
            </form>
          </nav>
          <main>
            {done ? (
              <p class="notice done" role="status">
                {done}
              </p>
            ) : null}
            {children}
          </main>
        </div>
      </body>
    </html>
  );
};

/** A page outside the portal: its door, before or after a session. */
export const Door: FC<{ title: string; refresh?: string; children?: Child }> = ({
  title,
  refresh,
  children,
}) => (
  <html lang="en">
    <Head title={title} {...(refresh ? { refresh } : {})} />
    <body>
      <main class="door">
        <h1>{title}</h1>
        {children}
      </main>
    </body>
  </html>
);
