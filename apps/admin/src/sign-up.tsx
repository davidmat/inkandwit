/**
 * The Sign-up page (decision 1254): whether anybody can make an account without an invitation,
 * and the limits that hold what such accounts cost.
 */
import { ALLOWANCE_MAX_EUR, type PortalSignUp } from "@library/schema";
import type { FC } from "hono/jsx";
import type { Typed } from "./route";

export const SignUpPage: FC<{
  signUp: PortalSignUp;
  error?: string;
  /** What was typed and refused. */
  typed?: Typed;
}> = ({ signUp, error, typed }) => {
  const { settings, accounts, sentToday } = signUp;
  return (
    <>
      <header class="head">
        <div>
          <h1>Sign-up</h1>
          <p class="lede">
            {settings.open
              ? "Open: anybody can make an account with an e-mail address, in the web app and from the iPhone app."
              : "Closed: an account is made from an invitation only."}
          </p>
        </div>
      </header>
      <p>
        {accounts} of {settings.ceiling} {settings.ceiling === 1 ? "account" : "accounts"} made this
        way, and {sentToday} of {settings.aDay} {settings.aDay === 1 ? "message" : "messages"} sent
        in the last 24 hours.
      </p>
      <form method="post" action="/sign-up">
        <fieldset>
          <legend>Who can join</legend>
          <p>
            You pay for what these accounts use, as for any other. They have a ceiling of their own,
            so they never take the place of somebody who is invited, and they start with no
            invitations to give. A link works for an hour. Closing sign-up stops new links; accounts
            that were made stay.
          </p>
          {error ? (
            <p class="error" role="alert">
              {error}
            </p>
          ) : null}
          <label>
            <input
              type="checkbox"
              name="open"
              value="1"
              checked={typed ? typed.open === "1" : settings.open}
            />
            Anybody can make an account
          </label>
          <label>
            Accounts made this way, at most
            <input
              type="number"
              name="ceiling"
              min="0"
              max="10000"
              required
              value={typed?.ceiling ?? settings.ceiling}
            />
          </label>
          <label>
            Messages with a link in 24 hours, at most
            <input
              type="number"
              name="aDay"
              min="0"
              max="1000"
              required
              value={typed?.aDay ?? settings.aDay}
            />
          </label>
          <label>
            Monthly allowance such an account starts with, in euros
            <input
              type="number"
              name="allowanceEur"
              min="0"
              max={ALLOWANCE_MAX_EUR}
              step="0.01"
              required
              value={typed?.allowanceEur ?? settings.allowanceEur}
            />
          </label>
          <button type="submit">Save</button>
        </fieldset>
      </form>
      <p>
        The allowance counts for accounts made after you save. Change one account's under{" "}
        <a href="/fair-use">Fair use</a>, where the ceiling for everyone holds these accounts too.
      </p>
    </>
  );
};
