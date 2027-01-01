/**
 * The frame of every page of the portal and the pieces the pages share (docs/admin-portal.md):
 * server-rendered Hono JSX in the Riso design system, with no client script. Everything shown
 * comes from `AdminService`, which returns accounts, settings and counts, never a word from a
 * library (decision 763). A page is in the file of its area, and the routes that answer with it
 * are in `routes/`, under the same area's name.
 */
import type { PortalAdmin, PortalWaiting } from "@library/schema";
import type { Child, FC } from "hono/jsx";
import { age, minute } from "./format";
import { Menu } from "./menu";

export type Section =
  | "overview"
  | "members"
  | "invites"
  | "requests"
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
  /** What waits, for the menu. Undefined from an API that does not count it yet. */
  waiting: PortalWaiting | undefined;
  webOrigin: string;
  benchOrigin: string;
  current: Section | null;
}

/**
 * A time as the page shows it: its age within the last week, with the time itself on the element
 * (#749), and otherwise the time. The pages run no script, so every time is UTC and says so.
 */
export const When: FC<{ at: number | null }> = ({ at }) => {
  if (at === null) return <>–</>;
  const old = age(at);
  return old ? (
    <time class="age" datetime={new Date(at).toISOString()} title={minute(at)}>
      {old}
    </time>
  ) : (
    <time datetime={new Date(at).toISOString()}>{minute(at)}</time>
  );
};

/** When a page was drawn, where its ages and its state are only as good as that moment. */
export const Drawn: FC = () => {
  const at = Date.now();
  return (
    <p class="muted drawn">
      As it was at <time datetime={new Date(at).toISOString()}>{minute(at)}</time>.
    </p>
  );
};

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
}> = ({ title, chrome, refresh, done, children }) => (
  <html lang="en">
    <Head title={title} {...(refresh ? { refresh } : {})} />
    <body>
      <a class="skip" href="#main">
        Skip to the page
      </a>
      <div class="shell">
        <Menu chrome={chrome} title={title} />
        <main id="main" tabindex={-1}>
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
