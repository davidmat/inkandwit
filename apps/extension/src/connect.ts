/**
 * The extension's connect page (decision 507). Its button opens the API's sign-in hand-off in a
 * new tab; that page posts a one-time code back to this one, and to no other page, and the
 * service worker exchanges it for the extension's session.
 */
import { EXTENSION_SIGN_IN_MESSAGE } from "@library/schema/urls";
import { API_URL } from "./config";
import type { Reply, Request } from "./messages";
import { unbroken } from "./name";

const status = document.getElementById("status") as HTMLElement;
const button = document.getElementById("connect") as HTMLButtonElement;
const apiOrigin = new URL(API_URL).origin;

button.addEventListener("click", () => {
  const url = new URL("/extension-sign-in", API_URL);
  url.searchParams.set("extension", chrome.runtime.id);
  // Not `noopener`: the hand-off page answers through `window.opener`.
  window.open(url.href, "_blank");
  status.textContent = unbroken(
    "Waiting for Ink & Wit in the tab that opened. Sign in there if it asks.",
  );
});

window.addEventListener("message", (event) => {
  if (event.origin !== apiOrigin) return;
  const data = event.data as { type?: unknown; code?: unknown } | null;
  if (data?.type !== EXTENSION_SIGN_IN_MESSAGE || typeof data.code !== "string") return;
  status.textContent = "Connecting…";
  const request: Request = { type: "redeem", code: data.code };
  chrome.runtime.sendMessage(request).then(
    (reply: Reply<unknown>) => {
      if (reply.ok) {
        button.hidden = true;
        (document.getElementById("title") as HTMLElement).textContent =
          unbroken("Connected to Ink & Wit");
        status.textContent =
          "Connected. Close this tab, then click the extension's button on any page to save it.";
      } else status.textContent = `Could not connect: ${reply.error} Try again.`;
    },
    (error: Error) => {
      status.textContent = `Could not connect: ${error.message} Try again.`;
    },
  );
});
