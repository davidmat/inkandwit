import { useContext, useState } from "react";
import { Account } from "./account";
import type { Api } from "./api";
import { SIGNED_IN } from "./events";
import { continueTo } from "./Home";
import { PageHeader, Said } from "./Layout";

/**
 * The page's title where the shell is around it (decision 910). Signed out, the card's lockup
 * stands above the page and its first line says what it is for; signed in, the page is a page of
 * the app like any other, and a page of the app has its name at the top.
 */
export function TitleInShell({ title }: { title: string }) {
  return useContext(Account) ? <PageHeader title={title} /> : null;
}

/**
 * The step before the admin portal (decisions 762 and 776). The portal opens only when a passkey
 * checked who was using it (fingerprint, face or PIN) for this session in the last five minutes;
 * when that was longer ago or never, the API's `/admin-sign-in` sends the admin here to use the
 * passkey again, and this page sends them back. It leads nowhere else: `?continue=` must be that
 * hand-off.
 */
export function Confirm({
  api,
  navigate = (url) => window.location.assign(url),
}: {
  api: Api;
  navigate?: (url: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = continueTo(window.location.search);
  if (!next || new URL(next).pathname !== "/admin-sign-in")
    return (
      <section className="sign-in" aria-label="Confirm it is you">
        <TitleInShell title="Confirm it is you" />
        <p className="welcome-line">There is nothing to confirm here.</p>
        <p>
          <a href="/">Back to the Library</a>
        </p>
      </section>
    );
  return (
    <section className="sign-in" aria-label="Confirm it is you">
      <TitleInShell title="Confirm it is you" />
      <p className="welcome-line">
        The admin portal asks for your passkey each time you open it. Confirm it is you to go on.
      </p>
      <button
        type="button"
        className="primary large"
        disabled={busy}
        onClick={async () => {
          setError(null);
          setBusy(true);
          try {
            await api.signIn({ verifyUser: true });
            // The shell loads the account again on this event, as after any sign-in.
            window.dispatchEvent(new Event(SIGNED_IN));
            navigate(next);
          } catch (e) {
            setError((e as Error).message);
            setBusy(false);
          }
        }}
      >
        Confirm with your passkey
      </button>
      <Said message={error} />
    </section>
  );
}
