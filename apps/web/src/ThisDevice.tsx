/**
 * Membership's "This device" (epic #131, part 1; decision 521): whether the Library is installed
 * here, with Install where the browser lets a page offer it and one line on how elsewhere. The
 * app never offers to install by itself; this section is the only place. Below it, what is kept
 * for reading offline (part 3, decision 525), with "Remove offline copies", and notifications for
 * the Bulletin with the devices that receive them (part 6, decision 528).
 */

import type { PushDevice } from "@library/schema";
import { useCallback, useEffect, useState } from "react";
import { Status } from "./announce";
import type { Api } from "./api";
import { failureKind } from "./failures";
import { isStandalone, useInstall } from "./install";
import {
  askToKeep,
  formatBytes,
  inSafariTab,
  removeOfflineCopies,
  type Storage,
  storageUse,
} from "./offline";
import { currentSubscription, pushBlocked, pushSupport, turnOff, turnOn } from "./push";
import { ago } from "./when";

/**
 * `pushOn`: the account's "At most one push notification a day" (decision 39), the switch for all
 * devices; null while it is not known, as without a connection, when the rest here still works.
 */
export function ThisDeviceSection({ api, pushOn }: { api: Api; pushOn: boolean | null }) {
  const install = useInstall();
  return (
    <section aria-labelledby="this-device" id="this-device-section" className="settings-section">
      <h2 id="this-device">This device</h2>
      {install.kind === "installed" ? (
        <p>Ink & Wit is installed on this device.</p>
      ) : install.kind === "offered" ? (
        <div className="this-device-install">
          <p>Install Ink & Wit to open it from the Dock, the taskbar or the Home Screen.</p>
          <button type="button" className="primary" onClick={() => void install.install()}>
            Install
          </button>
        </div>
      ) : (
        <p>Install Ink & Wit to open it from the Dock or the Home Screen. {install.hint}</p>
      )}
      <Notifications api={api} pushOn={pushOn} />
      <OfflineCopies />
    </section>
  );
}

function OfflineCopies() {
  const [storage, setStorage] = useState<Storage | null>(null);
  const [removed, setRemoved] = useState(false);
  const [refused, setRefused] = useState(false);
  const read = useCallback(() => {
    storageUse().then(setStorage, () => setStorage({ used: null, persisted: false }));
  }, []);
  useEffect(read, [read]);
  return (
    <div className="offline-copies">
      <h3>Offline copies</h3>
      <p>
        {storage?.used != null
          ? `${formatBytes(storage.used)} kept on this device: the app, and the Reading shelf and what you opened, to read without a network.`
          : "The app, the Reading shelf and what you opened are kept on this device, to read without a network."}{" "}
        {storage?.persisted
          ? "They stay until you remove them."
          : "The browser may remove them when it runs out of space."}
      </p>
      {inSafariTab(navigator.userAgent, isStandalone()) ? (
        <p className="muted">
          Safari deletes them after seven days without a visit; the installed app keeps them.
        </p>
      ) : null}
      {/* Kept storage also holds the changes that wait to be sent (decision 484). */}
      {storage && !storage.persisted ? (
        <button
          type="button"
          onClick={async () => {
            setRefused(!(await askToKeep()));
            read();
          }}
        >
          Keep offline copies on this device
        </button>
      ) : null}
      <button
        type="button"
        onClick={async () => {
          await removeOfflineCopies();
          setRemoved(true);
          read();
        }}
      >
        Remove offline copies
      </button>
      {refused ? (
        <Status>
          The browser did not agree. Most do once Ink & Wit is installed or opened often.
        </Status>
      ) : null}
      {removed ? <Status>Offline copies removed. The app itself stays.</Status> : null}
    </div>
  );
}

function Notifications({ api, pushOn }: { api: Api; pushOn: boolean | null }) {
  const support = pushSupport(globalThis as never, isStandalone());
  const [devices, setDevices] = useState<PushDevice[] | null>(null);
  const [setUp, setSetUp] = useState(true);
  const [here, setHere] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Why the devices could not be read: with no answer there is nothing here to turn on or off.
  const [unread, setUnread] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(pushBlocked);
  const load = useCallback(async () => {
    const [list, key, subscription] = await Promise.all([
      api.pushDevices(),
      api.pushKey(),
      currentSubscription().catch(() => null),
    ]);
    setDevices(list.devices);
    setSetUp(key.publicKey !== null);
    setHere(subscription?.endpoint ?? null);
    setUnread(null);
  }, [api]);
  useEffect(() => {
    const read = () => void load().catch((e: Error) => setUnread(e.message));
    read();
    window.addEventListener("online", read);
    return () => window.removeEventListener("online", read);
  }, [load]);
  const mine = devices?.find((device) => device.endpoint === here) ?? null;

  async function toggle(on: boolean) {
    setBusy(true);
    setStatus(null);
    setError(null);
    try {
      if (on) {
        const result = await turnOn(api);
        if (result.state === "denied") setBlocked(true);
        else if (result.state === "dismissed")
          setStatus("Notifications were not turned on. Tick the box again and choose Allow.");
        else if (result.state === "not-set-up") setSetUp(false);
        else setStatus("Notifications are on for this device.");
      } else {
        await turnOff(api, devices ?? []);
        setStatus("Notifications are off for this device.");
      }
      await load();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function remove(device: PushDevice) {
    setBusy(true);
    setStatus(null);
    setError(null);
    try {
      if (device.endpoint === here) await turnOff(api, devices ?? []);
      else await api.removePushDevice(device.id);
      setStatus(`${device.name} no longer gets notifications.`);
    } catch (e) {
      setError(`${device.name} could not be removed. ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
    await load().catch(() => {});
  }

  return (
    <div className="push-setting">
      <h3>Notifications</h3>
      <p>
        One notification a day at most, when the Librarian has a new Bulletin card, and none between
        22:00 and 08:00 where the device is. The app’s icon shows how many cards are new.
      </p>
      {pushOn !== false ? null : (
        <p className="muted">
          Nothing is sent while “At most one push notification a day”, under{" "}
          <a href="/membership?section=librarian">The Librarian</a>, is off.
        </p>
      )}
      {!setUp ? (
        <p className="muted">Notifications are not set up on this server yet.</p>
      ) : support === "home-screen-only" ? (
        <p className="muted">
          On iPhone and iPad, notifications work in the installed app: add the Library to the Home
          Screen, open it from there, and turn them on in this section.
        </p>
      ) : support === "unsupported" ? (
        <p className="muted">This browser cannot show notifications from Ink & Wit.</p>
      ) : unread !== null ? (
        <p className="muted">{failureKind(unread) === "away" ? "Needs a connection." : unread}</p>
      ) : blocked ? (
        <p>
          This browser blocks notifications from Ink & Wit. Allow them in its settings for this
          site, from the icon beside the address, or for the installed app in the settings of your
          device. Then open this page again.
        </p>
      ) : (
        <label className="check">
          <input
            type="checkbox"
            checked={mine !== null}
            disabled={busy || devices === null}
            onChange={(event) => void toggle(event.target.checked)}
          />{" "}
          Notify me on this device
        </label>
      )}
      {devices && devices.length > 0 ? (
        // A device is a row of the list (#390): its name and when it was last notified, and its
        // two moves at the row's end, under its name where the row is narrow.
        <ul className="cards push-devices" aria-label="Devices that receive notifications">
          {devices.map((device) => (
            <li key={device.id} className="card-row wide-actions">
              <div className="grow item-row">
                <span className="item-title">
                  {device.name}
                  {device.endpoint === here ? " (this device)" : ""}
                </span>
                <small className="meta">
                  {device.lastPushAt
                    ? `Last notified ${ago(device.lastPushAt)}`
                    : "Not notified yet"}
                </small>
              </div>
              <div className="row-actions">
                <button
                  type="button"
                  className="small"
                  disabled={busy}
                  onClick={async () => {
                    setError(null);
                    const sent = await api.testPushDevice(device.id).catch(() => null);
                    setStatus(
                      sent?.delivered
                        ? `A test was sent to ${device.name}.`
                        : `The test could not be sent to ${device.name}.`,
                    );
                    await load().catch(() => {});
                  }}
                >
                  Send a test
                </button>
                <button
                  type="button"
                  className="small"
                  disabled={busy}
                  aria-label={`Remove ${device.name}`}
                  onClick={() => void remove(device)}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {status ? <Status>{status}</Status> : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
