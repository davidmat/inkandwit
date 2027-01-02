/**
 * The menu beside every page (#744, decision 1551): the portal's pages in four groups, with how
 * many things wait beside the four that can hold something for the admin. The counts come with the
 * session every page asks for, so they cost no call of their own. Under 720 pixels the menu is one
 * closed line that names the page and opens the list: `<details>`, which needs no script.
 */
import type { PortalWaiting } from "@library/schema";
import type { FC } from "hono/jsx";
import type { Chrome, Section } from "./layout";

interface Place {
  key: Section;
  href: string;
  label: string;
  /** The count of `PortalWaiting` that stands beside it. */
  waits?: keyof PortalWaiting;
}

const OVERVIEW: Place = { key: "overview", href: "/", label: "Overview" };
export const GROUPS: { name: string; places: Place[] }[] = [
  {
    name: "People",
    places: [
      { key: "members", href: "/members", label: "Members" },
      { key: "invites", href: "/invites", label: "Invites" },
      { key: "requests", href: "/requests", label: "Requests", waits: "requests" },
      { key: "sign-up", href: "/sign-up", label: "Sign-up" },
      { key: "reports", href: "/reports", label: "Reports", waits: "reports" },
      {
        key: "data-requests",
        href: "/data-requests",
        label: "Data requests",
        waits: "dataRequests",
      },
      { key: "messages", href: "/messages", label: "Messages" },
    ],
  },
  {
    name: "Use",
    places: [
      { key: "fair-use", href: "/fair-use", label: "Fair use" },
      { key: "statistics", href: "/statistics", label: "Statistics" },
    ],
  },
  {
    name: "The app",
    places: [
      { key: "health", href: "/app-health", label: "Health", waits: "health" },
      { key: "jobs", href: "/jobs", label: "Background jobs" },
      { key: "integrations", href: "/integrations", label: "Integrations" },
      { key: "models", href: "/models", label: "Models" },
      { key: "feeds", href: "/feeds", label: "Feeds" },
      { key: "shared", href: "/shared-work", label: "Shared work" },
      { key: "stores", href: "/stores", label: "Stores" },
      { key: "iphone-app", href: "/iphone-app", label: "iPhone app" },
      { key: "app-review", href: "/app-review", label: "App review" },
    ],
  },
  { name: "Record", places: [{ key: "audit", href: "/audit", label: "Audit log" }] },
];

const Count: FC<{ n: number }> = ({ n }) =>
  n > 0 ? (
    <span class="count">
      {n > 99 ? "99+" : n}
      <span class="visually-hidden"> waiting</span>
    </span>
  ) : null;

export const Menu: FC<{ chrome: Chrome; title: string }> = ({ chrome, title }) => {
  // An API from before the counts answers a session without them.
  const waiting: Partial<PortalWaiting> = chrome.waiting ?? {};
  const link = ({ key, href, label, waits }: Place) => (
    <a href={href} aria-current={chrome.current === key ? "page" : undefined}>
      {label}
      <Count n={(waits && waiting[waits]) ?? 0} />
    </a>
  );
  const all = Object.values(waiting).reduce<number>((sum, n) => sum + (n ?? 0), 0);
  const here = [OVERVIEW, ...GROUPS.flatMap((group) => group.places)].find(
    (place) => place.key === chrome.current,
  );
  return (
    <nav class="side" aria-label="Admin portal">
      <div class="brand">Ink &amp; Wit</div>
      <div class="sub">Admin portal · {chrome.environment}</div>
      <details class="menu">
        <summary>
          <span class="here">
            <b>{here?.label ?? title}</b> {chrome.environment}
          </span>
          <span class="opens">
            Menu <Count n={all} />
          </span>
        </summary>
        <div class="places">
          {link(OVERVIEW)}
          {GROUPS.map(({ name, places }, at) => (
            <>
              <p id={`menu-${at}`}>{name}</p>
              <ul aria-labelledby={`menu-${at}`}>
                {places.map((place) => (
                  <li>{link(place)}</li>
                ))}
              </ul>
            </>
          ))}
          <div class="who">
            Signed in as
            <b>{chrome.admin.name}</b>
          </div>
          <a href={chrome.benchOrigin}>Model test bench</a>
          <a href={chrome.webOrigin}>Back to the app</a>
          <form method="post" action="/sign-out">
            <button type="submit">Sign out</button>
          </form>
        </div>
      </details>
    </nav>
  );
};
