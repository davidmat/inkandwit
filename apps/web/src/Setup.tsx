/**
 * The ways into a library that are not this app (milestone 19, criterion 20; decision 848): the
 * Chrome extension, and the connector an assistant is given. A new member is shown both on the
 * empty Library, beside Add, and Membership keeps them for later.
 *
 * Where each is found comes from the API (`GET /setup`), because it differs by environment: only
 * production has the extension in the Chrome Web Store. Without that answer (offline, on a first
 * visit) the guides are offered instead, which say the same.
 */
import type { ConnectedAssistant, ExtensionConnection, Setup } from "@library/schema";
import { useEffect, useState } from "react";
import { Status } from "./announce";
import type { Api } from "./api";
import { askToAdd } from "./events";
import { notify } from "./notify";
import { NO_HOVER, useMedia } from "./use-media";
import { day } from "./when";

/** The guides on the docs site, the same pages for every environment (decision 631). */
export const EXTENSION_GUIDE =
  "https://docs.inkandwit.app/getting-started#from-chrome-the-extension";
export const CONNECTOR_GUIDE = "https://docs.inkandwit.app/assistants";
export const SHARE_GUIDE = "https://docs.inkandwit.app/getting-started#from-android-and-chromeos";

/** Where the extension and the connector are found; null until the API has said, or if it cannot. */
export function useSetup(api: Api): Setup | null {
  const [setup, setSetup] = useState<Setup | null>(null);
  useEffect(() => {
    let shown = true;
    api
      .setup()
      .then((answer) => {
        if (shown) setSetup(answer);
      })
      // The guides stand in: this is help, and its failure is no error of the page's.
      .catch(() => {});
    return () => {
      shown = false;
    };
  }, [api]);
  return setup;
}

/** The Chrome extension: what it is for, and where to get it. */
export function ExtensionWay({ setup }: { setup: Setup | null }) {
  return (
    <>
      <p>
        The extension saves a page as you see it, with what a paywall or a sign-in keeps from a
        link, and lets you highlight on the page itself.
      </p>
      <p className="way-action">
        {setup?.extensionStore ? (
          <a
            className="button"
            href={setup.extensionStore}
            rel="noopener noreferrer"
            target="_blank"
          >
            Get the extension
          </a>
        ) : (
          <a className="button" href={EXTENSION_GUIDE} rel="noopener noreferrer" target="_blank">
            How to install the extension
          </a>
        )}
      </p>
      <p className="muted">
        <small>
          Once it is installed, press Connect on the page it opens. It then saves to your library,
          and to no one else's.
        </small>
      </p>
    </>
  );
}

/**
 * A phone's or a tablet's way in from other apps: its share sheet. It stands where the Chrome
 * extension stands on a computer, which such a device cannot install (decision 911).
 */
export function ShareWay() {
  return (
    <>
      <p>
        Share a link to Ink &amp; Wit from your browser or any other app. Add opens with the link
        filled in, and nothing is saved until you press Save.
      </p>
      <p className="way-action">
        <a className="button" href={SHARE_GUIDE} rel="noopener noreferrer" target="_blank">
          How to share to Ink &amp; Wit
        </a>
      </p>
      <p className="muted">
        <small>
          On Android, Ink &amp; Wit is in the share sheet once it is installed. On an iPhone or an
          iPad, a Shortcut puts it there.
        </small>
      </p>
    </>
  );
}

/** The connector: what an assistant can do with it, and the address it is added with. */
export function ConnectorWay({ setup }: { setup: Setup | null }) {
  const address = setup?.connector;
  return (
    <>
      <p>
        Claude, ChatGPT and other assistants can search your library and add to it. They cannot
        archive or delete anything, and every change they make is in your activity log.
      </p>
      {address ? (
        <p className="way-action copy-row">
          <span className="visually-hidden">The connector's address: </span>
          <code>{address}</code>
        </p>
      ) : null}
      {/* The address has the line; what is done with it stands under it, two buttons of one
          height (decision 911). Beside the address, Copy was a smaller button that fell to a
          line of its own where the card was narrow. */}
      <p className="way-action way-buttons">
        {address ? (
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard.writeText(address).then(
                () => notify({ name: "connector-copied", text: "Copied the connector's address." }),
                () =>
                  notify({
                    name: "connector-copied",
                    text: "Could not copy the address. Select it and copy it by hand.",
                  }),
              )
            }
          >
            Copy
          </button>
        ) : null}
        <a className="button" href={CONNECTOR_GUIDE} rel="noopener noreferrer" target="_blank">
          How to connect an assistant
        </a>
      </p>
      <p className="muted">
        <small>
          Add the address as a custom connector in your assistant, and sign in with your account
          when it asks. It then reaches your library, and no one else's.
        </small>
      </p>
    </>
  );
}

/**
 * What a new member sees first: the Library while it holds nothing. What comes of filling it, which
 * is why they came (decision 1960), then three ways to fill it, each with the one thing to press,
 * and a line for who brings a library from elsewhere. It is gone once anything is saved.
 */
export function Welcome({ api }: { api: Api }) {
  const setup = useSetup(api);
  // Nothing is offered that the device cannot do: no file is dropped on a phone, and no Chrome
  // extension installed on one.
  const touch = useMedia(NO_HOVER);
  return (
    <section className="first-ways" aria-labelledby="first-ways-title">
      <h2 id="first-ways-title">Welcome to your library</h2>
      <p>
        It is empty, and yours alone. Fill it, highlight what matters as you read, and the Librarian
        starts your Encyclopedia from it. There are three ways in.
      </p>
      <ol className="ways">
        <li>
          <h3>Add a link or a file</h3>
          <p>
            {touch
              ? "Paste one or more links, or choose a PDF, an EPUB or a text file."
              : "Paste one or more links, or drop a PDF, an EPUB or a text file anywhere on this page."}
          </p>
          <p className="way-action">
            <button type="button" className="primary" aria-haspopup="dialog" onClick={askToAdd}>
              Add
            </button>
          </p>
        </li>
        <li>
          {touch ? (
            <>
              <h3>Share from another app</h3>
              <ShareWay />
            </>
          ) : (
            <>
              <h3>Save from Chrome</h3>
              <ExtensionWay setup={setup} />
            </>
          )}
        </li>
        <li>
          <h3>Connect an assistant</h3>
          <ConnectorWay setup={setup} />
        </li>
      </ol>
      <p className="muted first-ways-more">
        Coming from another app? Paste a list of links into Add, and bring your feeds as an OPML
        file in Feeds.
      </p>
    </section>
  );
}

/** What a connection is, in the words of its row. */
const CONNECTED: Record<ExtensionConnection["client"], { name: string; the: string }> = {
  extension: { name: "Chrome extension", the: "the extension" },
  app: { name: "iPhone app", the: "the iPhone app" },
};

/**
 * The Chrome extensions and iPhone apps connected to the account, each with Disconnect (#240,
 * decision 1102). One that was disconnected asks to be connected again, which is one press in it.
 */
function Connected({ api }: { api: Api }) {
  const [connections, setConnections] = useState<ExtensionConnection[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    api
      .extensionConnections()
      .then((answer) => {
        if (shown) setConnections(answer.connections);
      })
      .catch((e: Error) => {
        if (shown) setError(e.message);
      });
    return () => {
      shown = false;
    };
  }, [api]);
  async function disconnect(id: string) {
    setBusy(true);
    setSaid(null);
    setError(null);
    try {
      setConnections((await api.disconnectExtension(id)).connections);
      setSaid("Disconnected. Within a minute it asks to be connected again.");
    } catch (e) {
      setError((e as Error).message);
      // The session may have ended elsewhere (another tab, its end): show the list as it is now.
      await api.extensionConnections().then(
        (answer) => setConnections(answer.connections),
        () => {},
      );
    } finally {
      setBusy(false);
    }
  }
  if (!connections) return error ? <p role="alert">{error}</p> : null;
  return (
    <>
      {connections.length ? (
        <ul className="invitation-rows" aria-label="Connected apps">
          {connections.map((connection) => (
            <li key={connection.id} className="invitation-row">
              <span className="grow passkey-name">
                <strong>{CONNECTED[connection.client].name}</strong>
                <span className="muted">
                  Connected on {day(connection.connectedAt)}, signed in until{" "}
                  {day(connection.expiresAt)}
                </span>
              </span>
              <button
                type="button"
                className="quiet-action"
                disabled={busy}
                aria-label={`Disconnect ${CONNECTED[connection.client].the} connected on ${day(connection.connectedAt)}`}
                onClick={() => void disconnect(connection.id)}
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No extension or iPhone app is connected to your account.</p>
      )}
      {said ? <Status>{said}</Status> : null}
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
}

/**
 * The assistants connected to the account, each with Disconnect (decision 1493). The name is the
 * one the assistant gave itself: text, and nothing more.
 */
function ConnectedAssistants({ api }: { api: Api }) {
  const [connections, setConnections] = useState<ConnectedAssistant[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    api
      .assistantConnections()
      .then((answer) => {
        if (shown) setConnections(answer.connections);
      })
      .catch((e: Error) => {
        if (shown) setError(e.message);
      });
    return () => {
      shown = false;
    };
  }, [api]);
  async function disconnect({ id, name }: ConnectedAssistant) {
    setBusy(true);
    setSaid(null);
    setError(null);
    try {
      setConnections((await api.disconnectAssistant(id)).connections);
      setSaid(
        `${name} is disconnected. It reaches your library again only if you connect it again.`,
      );
    } catch (e) {
      setError((e as Error).message);
      // It may have been disconnected elsewhere: show the list as it is now.
      await api.assistantConnections().then(
        (answer) => setConnections(answer.connections),
        () => {},
      );
    } finally {
      setBusy(false);
    }
  }
  if (!connections) return error ? <p role="alert">{error}</p> : null;
  return (
    <>
      {connections.length ? (
        <ul className="invitation-rows" aria-label="Connected assistants">
          {connections.map((connection) => (
            <li key={connection.id} className="invitation-row">
              <span className="grow passkey-name">
                <strong>{connection.name}</strong>
                <span className="muted">
                  Connected on {day(connection.connectedAt)},{" "}
                  {connection.lastUsedAt === null
                    ? "not used since"
                    : `last used on ${day(connection.lastUsedAt)}`}
                </span>
              </span>
              <button
                type="button"
                className="quiet-action"
                disabled={busy}
                aria-label={`Disconnect ${connection.name}, connected on ${day(connection.connectedAt)}`}
                onClick={() => void disconnect(connection)}
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No assistant is connected to your account.</p>
      )}
      {said ? <Status>{said}</Status> : null}
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
}

/** Membership's part for the same two ways, for a member whose library is no longer empty. */
export function ConnectionsSection({ api }: { api: Api }) {
  const setup = useSetup(api);
  return (
    <>
      {/* The part is named after both, so on a page of its own each keeps its heading. */}
      <section aria-labelledby="extension-way" className="settings-section own-heading">
        <h2 id="extension-way">The Chrome extension</h2>
        <ExtensionWay setup={setup} />
      </section>
      <section aria-labelledby="connected-apps" className="settings-section">
        <h2 id="connected-apps">Connected apps</h2>
        <Connected api={api} />
      </section>
      <section aria-labelledby="connector-way" className="settings-section">
        <h2 id="connector-way">Assistants</h2>
        <ConnectorWay setup={setup} />
        <ConnectedAssistants api={api} />
      </section>
    </>
  );
}
