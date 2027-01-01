/** Stands in for `src/config.ts` when the app is built for the screens (`vite --mode screens`). */
import { demoApi } from "./demo-api";
import { show } from "./show";

export const config = {
  apiUrl: "https://api.screens.test",
  commit: "screens",
  appName: "Ink & Wit",
  adminUrl: "https://admin.screens.test",
  siteUrl: "https://inkandwit.app",
  webmcpTrialToken: undefined,
  // No cross-fade in the harness, so its pictures do not change (decision 522); a test turns it on.
  viewTransitions: localStorage.getItem("screens.transitions") === "on",
  serviceWorker: false,
} satisfies Record<keyof typeof import("../src/config").config, unknown>;
/** The fixtures, or the library made to be shown, for the landing page's pictures (#784). */
export const api = localStorage.getItem("screens.show") ? show(demoApi) : demoApi;
