/**
 * The extension's connect page (decision 507), opened at install and from the toolbar button's
 * menu (it is no options page, decision 506). Its button opens the API's
 * sign-in hand-off in a new tab; that page posts a one-time code back to this one, and to no other
 * page, and the service worker exchanges it for the extension's session. Once connected, the page
 * offers to disconnect, which ends the session on the API too (#240).
 */
import { EXTENSION_SIGN_IN_MESSAGE } from "@library/schema/urls";
import { API_URL } from "./config";
import type { Reply, Request } from "./messages";
import { unbroken } from "./name";

const title = document.getElementById("title") as HTMLElement;
const status = document.getElementById("status") as HTMLElement;
const button = document.getElementById("connect") as HTMLButtonElement;
const disconnect = document.getElementById("disconnect") as HTMLButtonElement;
const apiOrigin = new URL(API_URL).origin;

async function ask<T>(request: Request): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(request)) as Reply<T>;
  if (!reply.ok) throw new Error(reply.error);
  return reply.value as T;
}

function showConnected(message: string): void {
  button.hidden = true;
  disconnect.hidden = false;
  title.textContent = unbroken("Connected to Ink & Wit");
  status.textContent = message;
}

function showNotConnected(message: string): void {
  disconnect.hidden = true;
  button.hidden = false;
  title.textContent = unbroken("Connect to Ink & Wit");
  status.textContent = message;
}

// Opened again later (from the toolbar button's menu), the page says it is connected already.
void ask<boolean>({ type: "connected" }).then(
  (connected) => {
    if (connected)
      showConnected(
        "This extension saves to your library. Disconnect it to stop it saving from this computer.",
      );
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
          : unbroken(
              "Disconnected on this computer. Ink & Wit could not be reached, so the connection also shows in Membership until you end it there.",
            ),
      );
    },
    (error: Error) => {
      disconnect.disabled = false;
      status.textContent = `Could not disconnect: ${error.message} Try again.`;
    },
  );
});

window.addEventListener("message", (event) => {
  if (event.origin !== apiOrigin) return;
  const data = event.data as { type?: unknown; code?: unknown } | null;
  if (data?.type !== EXTENSION_SIGN_IN_MESSAGE || typeof data.code !== "string") return;
  status.textContent = "Connecting…";
  ask<unknown>({ type: "redeem", code: data.code }).then(
    () =>
      showConnected(
        "Connected. Close this tab, then click the extension's button on any page to save it.",
      ),
    (error: Error) => {
      status.textContent = `Could not connect: ${error.message} Try again.`;
    },
  );
});
