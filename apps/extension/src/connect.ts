/**
 * The extension's connect page (decision 507), opened at install and from the toolbar button's
 * menu (it is no options page, decision 506). Its button opens the API's
 * sign-in hand-off in a new tab; that page posts a one-time code back to this one, and to no other
 * page, and the service worker exchanges it for the extension's session. Once connected, the page
 * names the account and offers to save the page that waited for the connection (#780), and to
 * disconnect, which ends the session on the API too (#240).
 */
import { pageIn } from "@library/i18n/page";
import { EXTENSION_CONNECTED_MESSAGE, EXTENSION_SIGN_IN_MESSAGE } from "@library/schema/urls";
import { API_URL } from "./config";
import { NO_ANSWER } from "./failures";
import type { Connection, ConnectRequest, Reply } from "./messages";
import { unbroken } from "./name";
import { inItsLanguage, spoken, translationOf } from "./words";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// The page's own words, before anything in it is looked up.
inItsLanguage(document.documentElement);
for (const part of spoken() === "en" ? [] : [document.head, element("page")])
  part.innerHTML = pageIn(part.innerHTML, translationOf);
const title = element("title");
const status = element("status");
const button = element<HTMLButtonElement>("connect");
const disconnect = element<HTMLButtonElement>("disconnect");
const saveWaiting = element<HTMLButtonElement>("save-waiting");
const apiOrigin = new URL(API_URL).origin;

async function ask<T>(request: ConnectRequest): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(request)) as Reply<T> | undefined;
  if (!reply) throw new Error(NO_ANSWER);
  if (!reply.ok) throw new Error(reply.error);
  return reply.value as T;
}

function showConnected({ name, waiting }: Connection, message: string): void {
  button.hidden = true;
  disconnect.hidden = false;
  saveWaiting.hidden = waiting === null;
  title.textContent = unbroken("Connected to Ink & Wit");
  const account = name ? `Connected as ${name}.` : "";
  const page = waiting ? `“${waiting}” is not saved yet.` : "";
  status.textContent = unbroken([account, message, page].filter(Boolean).join(" "));
}

function showNotConnected(message: string): void {
  disconnect.hidden = true;
  saveWaiting.hidden = true;
  button.hidden = false;
  title.textContent = unbroken("Connect to Ink & Wit");
  status.textContent = unbroken(message);
}

// What the keys are on this computer: a member may have changed them, and Chrome leaves a command
// without one when another extension had it first.
void chrome.commands.getAll().then((commands) => {
  for (const [name, id] of [
    ["_execute_action", "save-key"],
    ["highlight-selection", "highlight-key"],
  ]) {
    const key = commands.find((command) => command.name === name)?.shortcut;
    const place = element(id as string);
    place.hidden = !key;
    (place.querySelector("kbd") as HTMLElement).textContent = key ?? "";
  }
});
element("version").textContent = chrome.runtime.getManifest().version;

// Opened again later (from the toolbar button's menu), the page says it is connected already.
void ask<Connection>({ type: "connection" }).then(
  (connection) => {
    if (connection.connected)
      showConnected(connection, "Disconnect the extension to stop it saving from this computer.");
  },
  () => {},
);

button.addEventListener("click", () => {
  const url = new URL("/extension-sign-in", API_URL);
  url.searchParams.set("extension", chrome.runtime.id);
  // Not `noopener`: the hand-off page answers through `window.opener`.
  window.open(url.href, "_blank");
  status.textContent = unbroken(
    "Waiting for Ink & Wit in the tab that opened. Sign in there if it asks.",
  );
});

disconnect.addEventListener("click", () => {
  disconnect.disabled = true;
  status.textContent = "Disconnecting…";
  ask<boolean>({ type: "disconnect" }).then(
    (ended) => {
      disconnect.disabled = false;
      showNotConnected(
        ended
          ? "Disconnected. Connect again to save from this computer."
          : "Disconnected on this computer. Ink & Wit could not be reached, so the connection also shows in Membership until you end it there.",
      );
    },
    (error: Error) => {
      disconnect.disabled = false;
      status.textContent = unbroken(`Not disconnected. ${error.message} Try again.`);
    },
  );
});

saveWaiting.addEventListener("click", () => {
  saveWaiting.hidden = true;
  ask<boolean>({ type: "save-waiting" }).then(
    (saving) => {
      status.textContent = saving
        ? "The page is being saved, in its own tab."
        : "That page is not open any more. Open it again and press the extension's button there.";
    },
    (error: Error) => {
      status.textContent = unbroken(`Not saved. ${error.message}`);
    },
  );
});

window.addEventListener("message", (event) => {
  if (event.origin !== apiOrigin) return;
  const data = event.data as { type?: unknown; code?: unknown } | null;
  if (data?.type !== EXTENSION_SIGN_IN_MESSAGE || typeof data.code !== "string") return;
  status.textContent = "Connecting…";
  // The tab that handed the connection over waits to hear how it went (#780).
  const tell = (connected: boolean) =>
    (event.source as Window | null)?.postMessage(
      { type: EXTENSION_CONNECTED_MESSAGE, connected },
      apiOrigin,
    );
  ask<unknown>({ type: "redeem", code: data.code }).then(
    async () => {
      tell(true);
      const connection = await ask<Connection>({ type: "connection" }).catch(
        () => ({ connected: true, name: null, waiting: null }) satisfies Connection,
      );
      showConnected(connection, "Press the extension's button on any page to save it.");
    },
    (error: Error) => {
      tell(false);
      status.textContent = unbroken(`Not connected. ${error.message} Try again.`);
    },
  );
});
