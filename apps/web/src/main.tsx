import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { arrived } from "./arrive";
import { api, config } from "./config";
import { watchInstall } from "./install";
import { watchLaunchQueue } from "./launch";
import { handleAppLinks } from "./links";
import { WHEN_NOT_HERE } from "./NotHere";
import { applyReadingText, readReadingText } from "./Reading";
import { watchErrors } from "./report";
import { routeTree } from "./routeTree.gen";
import { registerServiceWorker, removeServiceWorker, startGate } from "./service-worker";
import { nameApp } from "./title";
import { screenTransition } from "./transitions";
import { enableOriginTrial, registerWebMcp } from "./webmcp";
import "./riso.css";

// Back and forward return to where the page was scrolled; a screen's code (and an item's data)
// loads when a link to it is pointed at (decision 411).
// A change of screen cross-fades the main pane (decision 522; `screenTransition` in transitions.ts).
const router = createRouter({
  routeTree,
  scrollRestoration: true,
  // An address with no page, and a page that broke, are said in the app's own words (decision 906).
  ...WHEN_NOT_HERE,
  defaultViewTransition: config.viewTransitions ? { types: screenTransition } : false,
});
handleAppLinks({
  navigate: (options) => router.navigate(options),
  // The route's path is enough to load its code and its loader's data.
  preloadRoute: ({ href }) =>
    router.preloadRoute({ to: new URL(href, location.origin).pathname as "/" }),
});

// Once another screen is drawn, the keyboard is on it and its name is said (#861).
router.subscribe("onRendered", arrived);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// The tab's title ends in this environment's name (decision 785).
nameApp(config.appName);

// An error nobody expected is counted, without its words (decision 1273).
watchErrors(
  (error) => api.reportClientError(error),
  () => router.state.matches.at(-1)?.fullPath ?? "/",
);

// The size and the lines of text for reading are as this browser's reader left them (decision 834).
applyReadingText(readReadingText(), { store: false });

// The service worker keeps the app on the device, only in a build (decision 524).
if (import.meta.env.PROD) {
  void (config.serviceWorker ? registerServiceWorker() : removeServiceWorker()).catch(() => {});
}

// Chrome's install offer is kept for Membership's "This device", never shown by itself.
watchInstall();
// PDF and EPUB files opened with the installed app are uploaded (decision 488).
watchLaunchQueue();

// WebMCP: tools for the browser's own agent, where the browser has the API (decision 323).
enableOriginTrial(config.webmcpTrialToken);
registerWebMcp(api, () => router.state.location.pathname);

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

// A start that asks a new version to take over renders once it has, or a moment later
// (decision 750): until then nothing the app asks for reaches the old version.
const started = import.meta.env.PROD && config.serviceWorker ? startGate : Promise.resolve();
void started.then(() => {
  // Asked now, beside the screen's code and not after it (#857).
  api.start?.(location.pathname, location.search);
  createRoot(root).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
});
