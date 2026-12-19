/**
 * Deleting your own account (milestone 19, criterion 12; docs/accounts.md), at the end of
 * Membership. The account closes at once and is gone for good after 30 days; until then, signing
 * in offers to keep it. The member types the account's name, so it is never done by one slip.
 */
import { type Me, REMOVAL_GRACE_DAYS } from "@library/schema";
import { type FormEvent, useEffect, useState } from "react";
import type { Api } from "./api";
import { signOutHere, signOutSteps } from "./sign-out";

/** Where the app goes once the account is closed: the welcome screen, which says until when. */
export const closedPath = (removalAt: number | null) =>
  removalAt === null ? "/" : `/?closed=${new Date(removalAt).toISOString().slice(0, 10)}`;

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
  useEffect(() => {
    api.me().then(setMe, () => {});
  }, [api]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!me) return;
    setError(null);
    setBusy(true);
    let removalAt: number | null = null;
    let refused: string | null = null;
    // As signing out does on this device, with the deletion in the place of the sign-out: this
    // device's push subscription, waiting changes and kept copies go only once the API has
    // closed the account.
    const closed = await signOutHere(
      {
        ...signOutSteps(api, me.id),
        signOut: async () => {
          try {
            ({ removalAt } = await api.leave(typed));
          } catch (e) {
            refused = (e as Error).message;
            throw e;
          }
        },
      },
      true,
    );
    if (closed) {
      navigate(closedPath(removalAt));
      return;
    }
    setBusy(false);
    setError(refused ?? "Your account could not be deleted just now. Nothing was changed.");
  }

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
            Until that day, signing in with your passkey offers to keep the account, with all of it.
            Changes still waiting on this device to be sent are discarded.
          </p>
          <label>
            {me ? `Type the name of your account, ${me.name}, to delete it` : "The account's name"}
            <input
              type="text"
              value={typed}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="danger"
            disabled={busy || !me || typed.trim() !== me.name.trim()}
          >
            Delete my account
          </button>
          {error ? <p role="alert">{error}</p> : null}
        </form>
      )}
    </section>
  );
}
