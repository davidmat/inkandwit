import { sitePath, spoken } from "@library/i18n";
import { type Me, notOpenWords, type SignInOffer } from "@library/schema";
import { useContext, useEffect, useState } from "react";
import { Account } from "./account";
import { Status } from "./announce";
import { type Api, ApiError } from "./api";
import { config } from "./config";
import { SIGNED_IN } from "./events";
import { NO_PASSKEYS, NO_PASSKEYS_BUT_GOOGLE } from "./failures";
import {
  dayInWords,
  forgetGoogleReturn,
  GoogleMark,
  type GoogleReturn,
  googleReturn,
} from "./google";
import { Loading, Said } from "./Layout";
import { type AllFilter, Library, type LibraryView } from "./Library";
import { notify } from "./notify";
import { WaitingHere } from "./OutboxNotice";
import { ONE_LINE } from "./one-line";
import { TermsLinks } from "./Terms";

/**
 * Where to go after signing in, from `?continue=`: only the API's sign-in hand-offs, which take the
 * owner back to the consent page of the MCP client that asked to connect (decision 183), to the
 * model test bench (decision 332), to the Chrome extension's connect page (decision 507), to the
 * iPhone app (decision 1102) or to the admin portal (decision 762). Anything else is ignored. Each has the lines the owner reads on the
 * way.
 */
const HAND_OFFS: Record<string, { signIn: string; signedIn: string }> = {
  "/assistant-sign-in": {
    signIn: "Sign in to connect an assistant to your library.",
    signedIn: "Signed in. Taking you back to connect your assistant…",
  },
  "/bench-sign-in": {
    signIn: "Sign in to open the model test bench.",
    signedIn: "Signed in. Taking you to the model test bench…",
  },
  "/extension-sign-in": {
    signIn: "Sign in to connect the extension to your library.",
    signedIn: "Signed in. Taking you back to connect the extension…",
  },
  "/app-sign-in": {
    signIn: "Sign in to open your library in the app.",
    signedIn: "Signed in. Taking you back to the app…",
  },
  "/admin-sign-in": {
    signIn: "Sign in to open the admin portal.",
    signedIn: "Signed in. Taking you to the admin portal…",
  },
};

const handOff = (next: string) => HAND_OFFS[new URL(next).pathname];

export function continueTo(search: string, apiUrl = config.apiUrl): string | null {
  const target = new URLSearchParams(search).get("continue");
  if (!target) return null;
  try {
    const url = new URL(target);
    return url.origin === new URL(apiUrl).origin && Object.hasOwn(HAND_OFFS, url.pathname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** A page of signing in or up, with where to go afterwards kept in its address (decision 1365). */
export const onTheWayTo = (path: "/" | "/sign-up", next: string | null) =>
  next ? `${path}?continue=${encodeURIComponent(next)}` : path;

/** Shows the library when signed in, and a passkey sign-in button otherwise. */
export function Home({
  api,
  navigate = (url) => window.location.assign(url),
  view,
  filter,
}: {
  api: Api;
  navigate?: (url: string) => void;
  /** The Library view to show; read from the address when not given. */
  view?: LibraryView;
  /** The All view's filters; read from the address when not given. */
  filter?: AllFilter;
}) {
  // Inside the shell the account is known, and the Library is drawn at once; alone, the page asks.
  const found = useContext(Account);
  const [me, setMe] = useState<Me | null | undefined>(found);
  const [error, setError] = useState<string | null>(null);
  const next = continueTo(window.location.search);

  useEffect(() => {
    if (found !== undefined) {
      setMe(found);
      return;
    }
    api.me().then(setMe, (e: Error) => {
      setMe(null);
      setError(e.message);
    });
  }, [api, found]);

  // Signed in with somewhere to continue to: back to the app that asked to connect.
  useEffect(() => {
    if (me && next) navigate(next);
  }, [me, next, navigate]);

  // Signed in, so the card that would say what a round trip to Google came to is not shown:
  // the word leaves the address all the same.
  useEffect(() => {
    if (!me) return;
    forgetGoogleReturn();
    if (keeping.take()) notify({ text: KEPT });
  }, [me]);

  if (me === undefined) return <Loading rows={6} />;
  if (me && next) return <p>{handOff(next)?.signedIn}</p>;
  if (me)
    return (
      <Library
        api={api}
        me={me}
        {...(view ? { view } : {})}
        {...(filter ? { initialFilter: filter } : {})}
      />
    );
  return (
    <SignIn api={api} next={next} onSignedIn={setMe} initialError={error} navigate={navigate} />
  );
}

/** This environment's support page, as the API names it in the same sentences (`members.ts`). */
const HELP = `${config.siteUrl.replace("https://", "")}${sitePath(spoken())}/support`;

/**
 * What the sign-in card says after a round trip to Google that signed nobody in (decision 816).
 * A member who deleted their own account is asked whether to keep it instead.
 */
export function googleSaid({ outcome, until }: GoogleReturn): string | null {
  switch (outcome) {
    case "unknown":
      return "No account opens with that Google account. Sign in with your passkey, or choose the Google account you added in Membership. If you were invited, open the link in your invitation first.";
    case "paused":
    case "closed":
      return notOpenWords(outcome, { until, help: HELP });
    case "invite":
      return "That invitation no longer works: it was used or withdrawn, or it is too old. If somebody invited you, ask them for a new one.";
    case "off":
      return "Signing in with Google is not available.";
    case "failed":
    case "other":
    case "taken":
      return "The round trip to Google did not finish, and nothing was changed. Try again. If you were making an account, open your invitation again.";
    default:
      return null;
  }
}

/** What the library says first to a member who kept the account they had deleted (#948). */
export const KEPT = "Your account is open again.";

/**
 * That a member asked Google to keep their account, while the page is away there: it comes back
 * signed in, with nothing in its address that says so.
 */
const KEEPING = "library.keeping-account";
const keeping = {
  begin: () => {
    try {
      sessionStorage.setItem(KEEPING, "1");
    } catch {
      // Without it the account is kept all the same, and nothing is said.
    }
  },
  take: (): boolean => {
    try {
      const was = sessionStorage.getItem(KEEPING) !== null;
      sessionStorage.removeItem(KEEPING);
      return was;
    } catch {
      return false;
    }
  },
};

/**
 * The landing page of this environment, which says what this is, at its request slip (decision
 * 810): a try on staging asks staging.
 */
export const ASK_FOR_INVITATION = `${config.siteUrl}${sitePath(spoken())}/#invitation`;
const SITE = config.siteUrl.replace(/^https?:\/\//, "");

/**
 * The welcome screen's form: one passkey button (decision 297), and "Continue with Google" under
 * it where the admin turned that on (decisions 816 and 818).
 */
export function SignIn({
  api,
  next = continueTo(window.location.search),
  onSignedIn = () => {},
  initialError = null,
  navigate = (url) => window.location.assign(url),
  again = false,
}: {
  api: Api;
  next?: string | null;
  onSignedIn?: (me: Me) => void;
  initialError?: string | null;
  /** Leaves the app for another address: Google's, for a round trip. */
  navigate?: (url: string) => void;
  /** Over a page whose session ended: the card says so, and offers no new account. */
  again?: boolean;
}) {
  const passkeys = api.passkeysWork?.() !== false;
  // What a round trip to Google came to, read once from the address it came back to.
  const [returned] = useState(() => googleReturn(window.location.search));
  const [error, setError] = useState<string | null>(
    initialError ?? (returned ? googleSaid(returned) : null),
  );
  const [busy, setBusy] = useState(false);
  // What else the card may offer; undefined until the API has said, null when it could not. The
  // card keeps the room of it meanwhile, and its first line is the same either way, so nothing
  // moves under a pointer (#948).
  const [offer, setOffer] = useState<SignInOffer | null | undefined>(undefined);
  // A member who deleted their own account and can still keep it: the words for it, and the way
  // they signed in, which is the way they keep it.
  const [deleted, setDeleted] = useState<{ said: string; by: "passkey" | "google" } | null>(
    returned?.outcome === "deleted"
      ? {
          said: notOpenWords("deleted", { until: returned.until, help: HELP }),
          by: "google",
        }
      : null,
  );
  const closedOn = closedDay(window.location.search);

  useEffect(() => {
    forgetGoogleReturn();
    keeping.take();
    // Without an answer the card offers the passkey alone.
    api.signInOffer().then(setOffer, () => setOffer(null));
  }, [api]);

  async function signIn(keepAccount: boolean) {
    setError(null);
    setBusy(true);
    try {
      const me = await api.signIn(keepAccount ? { keepAccount } : undefined);
      if (keepAccount) notify({ text: KEPT });
      onSignedIn(me);
      window.dispatchEvent(new Event(SIGNED_IN));
    } catch (e) {
      // 409: the passkey was accepted, and the account is one its member deleted.
      if (e instanceof ApiError && e.status === 409 && !keepAccount)
        setDeleted({ said: e.message, by: "passkey" });
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** Leaves for Google. The page it comes back to says what came of it. */
  async function withGoogle(keepAccount: boolean) {
    setError(null);
    setBusy(true);
    try {
      const url = await api.googleStart({
        purpose: "sign-in",
        ...(next ? { continue: next } : {}),
        ...(keepAccount ? { keepAccount } : {}),
      });
      if (keepAccount) keeping.begin();
      navigate(url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  if (deleted)
    return (
      <section className="sign-in" aria-label="Keep your account">
        <p className="welcome-line" role="status">
          {deleted.said}
        </p>
        <button
          type="button"
          className="primary large"
          disabled={busy}
          onClick={() => void (deleted.by === "google" ? withGoogle(true) : signIn(true))}
        >
          Keep my account
        </button>
        <p className="muted">
          <small>
            {deleted.by === "google"
              ? "You continue with Google once more. To leave it deleted, close this page."
              : "Your passkey is asked for once more. To leave it deleted, close this page."}
          </small>
        </p>
        <Said message={error} />
        <TermsLinks />
      </section>
    );
  return (
    <section className="sign-in" aria-label="Sign in">
      <p className="welcome-line">
        {again
          ? "You were signed out. Sign in to carry on: this page stays as it is, with what you typed."
          : closedOn
            ? `Your account is closed and will be deleted for good on ${closedOn}. To keep it, sign in before then.`
            : (next && handOff(next)?.signIn) ||
              `${ONE_LINE} Sign in the way you made your account.`}
      </p>
      <WaitingHere api={api} />
      {passkeys ? (
        <button
          type="button"
          className="primary large"
          disabled={busy}
          onClick={() => void signIn(false)}
        >
          Sign in with a passkey
        </button>
      ) : (
        <Status>{offer?.google ? NO_PASSKEYS_BUT_GOOGLE : NO_PASSKEYS}</Status>
      )}
      {offer?.google || offer === undefined ? (
        <button
          type="button"
          className={offer ? "large with-google" : "large with-google not-yet"}
          disabled={busy || !offer}
          onClick={() => void withGoogle(false)}
        >
          <GoogleMark />
          Continue with Google
        </button>
      ) : null}
      <Said message={error} />
      <p className="sign-in-help">
        <a href="/recover">Lost your passkey?</a>
      </p>
      {offer && !again ? (
        <p className="sign-in-help">
          {offer.signUp ? (
            <>
              New here? <a href={onTheWayTo("/sign-up", next)}>Create an account</a>
            </>
          ) : (
            <>
              No account yet? Ink &amp; Wit is by invitation:{" "}
              <a href={ASK_FOR_INVITATION}>ask for one at {SITE}</a>.
            </>
          )}
        </p>
      ) : null}
      {offer?.password ? (
        <PasswordForm
          api={api}
          onSignedIn={(me) => {
            onSignedIn(me);
            window.dispatchEvent(new Event(SIGNED_IN));
          }}
        />
      ) : null}
      <TermsLinks />
    </section>
  );
}

/**
 * The way in for whoever reviews the iPhone app at Apple (decision 1252): shown only while the
 * admin has it open, and closed up, since no member has a password.
 */
function PasswordForm({ api, onSignedIn }: { api: Api; onSignedIn: (me: Me) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setError(null);
    setBusy(true);
    try {
      onSignedIn(await api.reviewSignIn(username, password));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <details className="sign-in-password">
      <summary>Sign in with a password</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <p className="muted">
          <small>For App Review only. Members sign in with a passkey.</small>
        </p>
        <label>
          User name
          <input
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button type="submit" className="large" disabled={busy}>
          Sign in
        </button>
        <Said message={error} />
      </form>
    </details>
  );
}

/** The day in `?closed=`, where the app lands after a member deleted their account, in words. */
export function closedDay(search: string): string | null {
  return dayInWords(new URLSearchParams(search).get("closed"));
}
