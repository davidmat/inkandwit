/**
 * Deleting your own account (milestone 19, criterion 12; docs/accounts.md), at the end of
 * Membership. The account closes at once and is gone for good after 30 days; until then, signing
 * in offers to keep it. The member types the account's name, so it is never done by one slip.
 */
import { ACCOUNT_NAME_MAX, type Me, REMOVAL_GRACE_DAYS, type SignInWays } from "@library/schema";
import { type FormEvent, useEffect, useId, useState } from "react";
import { Status } from "./announce";
import type { Api } from "./api";
import { signOutHere, signOutSteps } from "./sign-out";

/** Where the app goes once the account is closed: the welcome screen, which says until when. */
export const closedPath = (removalAt: number | null) =>
  removalAt === null ? "/" : `/?closed=${new Date(removalAt).toISOString().slice(0, 10)}`;

/** The session was over before the deletion reached the API, so the account is as it was. */
export const SIGNED_OUT_BEFORE =
  "You were signed out before the account could be deleted. Sign in and try again.";
/** No answer came and the session is over, which both a deletion and a lost session look like. */
export const COULD_NOT_TELL =
  "The answer did not reach this device, and you are signed out, so it is not certain that the account was deleted. Sign in to see: a deleted account says until when you can keep it.";

/** How a member gets back to a deleted account: with what they sign in with now. */
function wayBack(ways: SignInWays | null): string {
  if (!ways?.google) return "signing in with your passkey";
  return ways.passkeys.length > 0
    ? "signing in with your passkey or with Google"
    : "signing in with Google";
}

export function DeleteAccountSection({
  api,
  navigate = (url) => window.location.assign(url),
}: {
  api: Api;
  navigate?: (url: string) => void;
}) {
  const [me, setMe] = useState<Me | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [ways, setWays] = useState<SignInWays | null>(null);
  const hint = useId();
  useEffect(() => {
    api.me().then(setMe, () => {});
    api.signInWays().then(setWays, () => {});
  }, [api]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!me) return;
    setError(null);
    setBusy(true);
    let removalAt: number | null = null;
    let refused: { message: string; status?: number } | null = null;
    const steps = signOutSteps(api, me.id);
    // As signing out does on this device, with the deletion in the place of the sign-out: this
    // device's push subscription, waiting changes and kept copies go only once the API has
    // closed the account.
    const closed = await signOutHere(
      {
        ...steps,
        signOut: async () => {
          try {
            ({ removalAt } = await api.leave(typed));
          } catch (e) {
            refused = e as Error & { status?: number };
            throw e;
          }
        },
      },
      true,
      false,
    );
    if (closed) {
      navigate(closedPath(removalAt));
      return;
    }
    const why = refused as { message: string; status?: number } | null;
    const ended = why?.status === 401;
    const unsure = why !== null && why.status === undefined && !(await steps.stillSignedIn());
    setBusy(false);
    setOver(ended || unsure);
    setError(
      ended
        ? SIGNED_OUT_BEFORE
        : unsure
          ? COULD_NOT_TELL
          : (why?.message ?? "Your account could not be deleted just now. Nothing was changed."),
    );
  }

  // Said once what is typed can no longer become the name, not at its first letter.
  const other = me !== null && !me.name.trim().startsWith(typed.trim());

  return (
    <section
      aria-labelledby="delete-account"
      id="delete-account-section"
      className="settings-section"
    >
      <h2 id="delete-account">Delete your account</h2>
      {me?.admin ? (
        <p className="muted">
          This account looks after Ink &amp; Wit for everyone who uses it, so it cannot be deleted
          here.
        </p>
      ) : (
        <form className="delete-account" onSubmit={(event) => void submit(event)}>
          <p>
            Deleting closes your account now. You are signed out everywhere, the extension and any
            connected assistant stop working, and the Librarian stops. {REMOVAL_GRACE_DAYS} days
            later everything is deleted for good: your library, highlights, notes, Encyclopedia and
            what the Librarian knows about you.
          </p>
          <p className="muted">
            Until that day, {wayBack(ways)} offers to keep the account, with all of it. Changes
            still waiting on this device to be sent are discarded.
          </p>
          <label>
            {me ? `Type the name of your account, ${me.name}, to delete it` : "The account's name"}
            <input
              type="text"
              value={typed}
              autoComplete="off"
              // Typed as it is: a phone would begin it with a capital, and it would not match.
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={ACCOUNT_NAME_MAX}
              aria-describedby={other ? hint : undefined}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          {other ? (
            <div id={hint}>
              <Status>That is not the account's name.</Status>
            </div>
          ) : null}
          <button
            type="submit"
            className="danger"
            disabled={busy || !me || typed.trim() !== me.name.trim()}
          >
            Delete my account
          </button>
          {error ? (
            <p role="alert">
              {error}
              {over ? (
                <>
                  {" "}
                  <a href="/">Sign in</a>
                </>
              ) : null}
            </p>
          ) : null}
        </form>
      )}
    </section>
  );
}
