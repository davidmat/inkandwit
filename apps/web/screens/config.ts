/** Stands in for `src/config.ts` when the app is built for the screens (`vite --mode screens`). */
import { demoApi } from "./demo-api";

export const config = {
  apiUrl: "https://api.screens.test",
  commit: "screens",
  appName: "Ink & Wit",
  adminUrl: "https://admin.screens.test",
  siteUrl: "https://inkandwit.app",
  // No cross-fade in the harness, so its pictures do not change (decision 522); a test turns it on.
  viewTransitions: localStorage.getItem("screens.transitions") === "on",
  serviceWorker: false,
};
export const api = demoApi;
