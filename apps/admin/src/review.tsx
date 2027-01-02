/**
 * The App review page (decision 1252): one demo account with a user name and a password, for
 * whoever reviews the iPhone app at Apple. The password is shown in the answer that made it.
 */
import type { PortalReview, ReviewOpened } from "@library/schema";
import type { FC } from "hono/jsx";
import { Sure } from "./sure";

const DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

export const AppReviewPage: FC<{
  review: PortalReview;
  /** What was just made. */
  opened?: ReviewOpened;
  error?: string;
}> = ({ review, opened, error }) => (
  <>
    <header class="head">
      <div>
        <h1>App review</h1>
        <p class="lede">
          Apple's reviewer needs a user name and a password. Opening the way in makes a demo account
          of its own, never a member's, with a few of the project's own pages in it. While it is
          open, the sign-in card has the line "Sign in with a password".
        </p>
      </div>
    </header>
    <section class="card workload" aria-labelledby="way-in">
      <h2 id="way-in">The way in</h2>
      {error ? (
        <p class="error" role="alert">
          {error}
        </p>
      ) : null}
      {opened ? (
        <div role="status">
          <p>
            Copy both into App Store Connect now, under App Review Information. The password is not
            shown again.
          </p>
          <p>
            User name: <code>{opened.username}</code>
          </p>
          <p>
            Password: <code>{opened.password}</code>
          </p>
        </div>
      ) : null}
      {review.open ? (
        <>
          <p>
            Open since {DAY.format(review.openedAt)}, with the user name{" "}
            <code>{review.username}</code>. Leave it open while the app is in the store: Apple looks
            at every new version.
          </p>
          <form method="post" action="/app-review">
            <input type="hidden" name="what" value="open" />
            <Sure>End the password Apple was given</Sure>
            <button type="submit">Make a new password</button>
          </form>
          <p>A new password ends the old one and signs the demo account out everywhere.</p>
          <form method="post" action="/app-review">
            <input type="hidden" name="what" value="close" />
            <Sure>Delete the demo account with all that is in it, and end its password</Sure>
            <button type="submit" class="danger">
              Close it and remove the demo account
            </button>
          </form>
        </>
      ) : (
        <>
          <p>
            Closed: nothing signs in with a password. It also closes when the reviewer tries
            deleting the account; open it again before the next version is sent in.
          </p>
          <form method="post" action="/app-review">
            <input type="hidden" name="what" value="open" />
            <button type="submit">Open it</button>
          </form>
        </>
      )}
    </section>
  </>
);
