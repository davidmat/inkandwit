/**
 * The Feeds pages (issue #154, decision 1012): the feeds made from pages that have none, how each
 * one does, and one of them with its recipe to try, correct or have a model write again. A feed's
 * page is a public address; nothing here knows who asked for it or who reads it.
 */
import type {
  Failed,
  FeedPageEntry,
  FeedPreview,
  FeedProblem,
  FeedRecipe,
  ManagedFeed,
  ManagedFeedDetail,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { When } from "./layout";
import { Sure } from "./sure";

const PROBLEMS: Record<FeedProblem, string> = {
  address: "the address is not on the public web",
  robots: "the site's robots.txt asks for the page not to be read",
  unreachable: "the site did not answer",
  failed: "the app itself failed; the log of the feeds Worker names the error",
  refused: "the site refused to show the page",
  gone: "the page is gone",
  "no-page": "the address holds no web page",
  "too-large": "the page is too large",
  empty: "the recipe finds nothing on the page, which may have changed",
  recipe: "a selector of the recipe cannot be read",
  paused: "the feed is paused",
  full: "there are as many feeds as there may be",
};

const State: FC<{ feed: ManagedFeed }> = ({ feed }) =>
  feed.state === "paused" ? (
    <span class="chip">Paused</span>
  ) : feed.problem ? (
    <span class="chip failed">Failing</span>
  ) : feed.state === "resting" ? (
    <span class="chip">Resting</span>
  ) : (
    <span class="chip ok">Working</span>
  );

const path = (id: string) => `/feeds/${encodeURIComponent(id)}`;
const host = (address: string) => {
  try {
    return new URL(address).hostname.replace(/^www\./, "");
  } catch {
    return address;
  }
};

export const FeedsPage: FC<{ feeds: ManagedFeed[] }> = ({ feeds }) => (
  <>
    <header class="head">
      <div>
        <h1>Feeds</h1>
        <p class="lede">
          Feeds the app made from pages that have none, for whoever asked in Subscribe. A page is
          read once in one to twenty-four hours, and left alone once nobody has read its feed for
          thirty days. Who asked for a feed, and who reads it, is not kept.
        </p>
      </div>
    </header>
    {feeds.length === 0 ? (
      <p class="muted">No feed has been made yet.</p>
    ) : (
      <section class="table-wrap" aria-label="Feeds" tabindex={0}>
        <table class="stacked">
          <thead>
            <tr>
              <th scope="col">Feed</th>
              <th scope="col">State</th>
              <th scope="col">Last read</th>
              <th scope="col" class="num">
                Entries found
              </th>
              <th scope="col">Failing since</th>
            </tr>
          </thead>
          <tbody>
            {feeds.map((feed) => (
              <tr>
                <td class="shared-page">
                  <a href={path(feed.id)}>{feed.title}</a>
                  <div class="muted">{host(feed.pageUrl)}</div>
                </td>
                <td>
                  <State feed={feed} />
                  {feed.ownFeed ? <div class="muted">Has a feed of its own now</div> : null}
                </td>
                <td data-label="Last read">
                  <When at={feed.lastRunAt} />
                </td>
                <td class="num" data-label="Entries found">
                  {feed.lastFound ?? "–"}
                </td>
                <td data-label="Failing since">
                  <div>
                    <When at={feed.failingSince} />
                    {feed.problem ? <div class="muted">{PROBLEMS[feed.problem]}</div> : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    )}
  </>
);

/** Only a web address is a link: whatever else an address may be, it is shown as text. */
const Address: FC<{ to: string }> = ({ to }) =>
  /^https?:\/\//i.test(to) ? (
    <a class="address" href={to} rel="noopener noreferrer">
      {to}
    </a>
  ) : (
    <span class="address">{to}</span>
  );

const Entries: FC<{ label: string; entries: FeedPageEntry[] }> = ({ label, entries }) => (
  <section class="table-wrap" aria-label={label} tabindex={0}>
    <table>
      <thead>
        <tr>
          <th scope="col">Entry</th>
          <th scope="col">Date</th>
          <th scope="col">Summary</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr>
            <td class="shared-page">
              {entry.title}
              <div class="muted">
                <span class="address">{entry.url}</span>
              </div>
            </td>
            <td>
              <When at={entry.published} />
            </td>
            <td class="shared-note">{entry.summary ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </section>
);

const FIELDS: { part: keyof FeedRecipe; label: string; help: string }[] = [
  { part: "entry", label: "Entry", help: "The element of one entry, repeated for each." },
  {
    part: "link",
    label: "Link",
    help: "In it, the link to the entry. Empty when the entry is itself the link.",
  },
  {
    part: "title",
    label: "Title",
    help: "In it, the title. Empty when the link's own text is the title.",
  },
  { part: "date", label: "Date", help: "In it, the date. Empty when the page shows none." },
  { part: "summary", label: "Summary", help: "In it, a short text. Empty when there is none." },
];

/** What was tried: a recipe that is not saved yet, and what it finds. */
export interface Trial {
  title: string;
  recipe: FeedRecipe;
  preview?: FeedPreview;
  /** Why it was not taken. */
  refused?: Failed;
  /** Whether a model wrote it. */
  repaired?: boolean;
}

/** What stands in a page of Feeds when there is nothing to show: a feed that is gone, or no Worker. */
export const FeedsMissing: FC<{ failed: Failed; list: boolean }> = ({ failed, list }) => (
  <>
    <h1>{list ? "Feeds" : "A feed"}</h1>
    <p class="error" role="alert">
      {failed.error}
    </p>
    {failed.kind === "away" ? (
      <p>
        What its readers were given last stays with them. <a href="/app-health">Health</a> shows the
        errors of every Worker.
      </p>
    ) : null}
    {list ? null : (
      <p>
        <a class="alone" href="/feeds">
          All feeds
        </a>
      </p>
    )}
  </>
);

export const FeedPage: FC<{
  feed: ManagedFeedDetail;
  trial?: Trial;
  /** Why the last press changed nothing. */
  refused?: Failed;
}> = ({ feed, trial, refused }) => {
  const recipe = trial?.recipe ?? feed.recipe;
  return (
    <>
      <header class="head">
        <div>
          <p class="muted">
            <a class="alone" href="/feeds">
              Feeds
            </a>
          </p>
          <h1 class="shared-title">{feed.title}</h1>
        </div>
      </header>

      {(refused ?? trial?.refused) ? (
        <p class="error" role="alert">
          {(refused ?? trial?.refused)?.error}
        </p>
      ) : null}
      {trial?.preview ? (
        <section class="card workload" aria-labelledby="preview">
          <h2 id="preview">{trial.repaired ? "What the model's recipe finds" : "Preview"}</h2>
          {"problem" in trial.preview ? (
            <p class="error" role="alert">
              Nothing: {PROBLEMS[trial.preview.problem]}.
            </p>
          ) : (
            <>
              <p>
                {trial.preview.entries.length === 1
                  ? "1 entry"
                  : `${trial.preview.entries.length} entries`}{" "}
                on the page as it is now. The recipe is not saved yet.
              </p>
              <Entries label="Entries the recipe finds" entries={trial.preview.entries} />
            </>
          )}
        </section>
      ) : null}

      <section class="card workload" aria-labelledby="state">
        <h2 id="state">
          State <State feed={feed} />
        </h2>
        {feed.problem ? (
          <p class="error">
            Failing, first <When at={feed.failingSince} />: {PROBLEMS[feed.problem]}.
          </p>
        ) : null}
        {feed.ownFeed ? (
          <p class="notice">
            The page now names a feed of its own: <Address to={feed.ownFeed} />. Its readers are
            better off with that one.
          </p>
        ) : null}
        <dl class="facts">
          <dt>Page</dt>
          <dd>
            <Address to={feed.pageUrl} />
          </dd>
          <dt>Feed</dt>
          <dd>
            <Address to={feed.address} />
          </dd>
          <dt>Page last read</dt>
          <dd>
            <When at={feed.lastRunAt} />
          </dd>
          <dt>Next</dt>
          <dd>
            {feed.state === "active" ? <When at={feed.nextRunAt} /> : "When it is active again"}
          </dd>
          <dt>Feed last asked for</dt>
          <dd>
            <When at={feed.lastReadAt} />
          </dd>
        </dl>
        <div class="actions">
          <form method="post" action={`${path(feed.id)}/run`}>
            <button type="submit">Read the page now</button>
          </form>
          <form method="post" action={`${path(feed.id)}/pause`}>
            <input type="hidden" name="paused" value={feed.state === "paused" ? "0" : "1"} />
            <button type="submit">{feed.state === "paused" ? "Resume" : "Pause"}</button>
          </form>
          <form method="post" action={`${path(feed.id)}/repair`}>
            <button type="submit">Repair with a model</button>
          </form>
        </div>
        <p class="muted">
          A repair asks the model of <a href="/models#recipe">Feeds from pages</a> for a new recipe
          and shows what it finds. It is booked to your own allowance, and nothing changes until you
          save it.
        </p>
      </section>

      <section class="card workload" aria-labelledby="recipe">
        <h2 id="recipe">Recipe</h2>
        <form method="post" action={path(feed.id)}>
          <p>
            <label>
              Name of the feed
              <br />
              <input
                type="text"
                name="title"
                value={trial?.title ?? feed.title}
                maxlength={200}
                required
              />
            </label>
          </p>
          {FIELDS.map(({ part, label, help }) => (
            <p>
              <label for={`recipe-${part}`}>{label}</label>
              <input
                type="text"
                id={`recipe-${part}`}
                name={part === "title" ? "title-selector" : part}
                value={recipe[part] ?? ""}
                maxlength={300}
                spellcheck={false}
                autocapitalize="off"
                autocomplete="off"
                aria-describedby={`recipe-${part}-help`}
                required={part === "entry"}
              />
              <br />
              <span class="muted" id={`recipe-${part}-help`}>
                {help}
              </span>
            </p>
          ))}
          <div class="actions">
            <button type="submit" formaction={`${path(feed.id)}/preview`}>
              Preview
            </button>
            <button type="submit" class="primary">
              Save
            </button>
          </div>
        </form>
      </section>

      <section class="card workload" aria-labelledby="entries">
        <h2 id="entries">In the feed now</h2>
        {feed.entries.length ? (
          <Entries label="Entries in the feed" entries={feed.entries} />
        ) : (
          <p class="muted">Nothing yet.</p>
        )}
      </section>

      <section class="card workload" aria-labelledby="delete">
        <h2 id="delete">Delete</h2>
        <form method="post" action={`${path(feed.id)}/delete`}>
          <p>
            The feed's address stops working for everyone who reads it. What they saved from it
            stays in their libraries. Somebody who asks for a feed of this page again gets a new
            one.
          </p>
          <Sure>Delete this feed for everyone</Sure>
          <button type="submit" class="danger">
            Delete the feed
          </button>
        </form>
      </section>
    </>
  );
};
