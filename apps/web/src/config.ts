import { createApi, network } from "./api";
import { withOutbox } from "./outbox-api";

/** Build-time configuration, injected by the deploy pipeline through Vite environment variables. */
export const config = {
  apiUrl: import.meta.env.VITE_API_URL ?? "http://localhost:8787",
  commit: import.meta.env.VITE_COMMIT ?? "local",
  /** The app's name in this environment, as in its manifest (decision 520). */
  appName: import.meta.env.VITE_APP_NAME || "Ink & Wit",
  /** The admin portal's address (decision 762), for the link an admin follows to it. */
  adminUrl: import.meta.env.VITE_ADMIN_URL ?? "http://localhost:8792",
  /** The landing site's address in this environment: its request slip and its support page. */
  siteUrl: import.meta.env.VITE_SITE_URL ?? "http://localhost:5175",
  /** Chrome's WebMCP origin-trial token for this environment's web host, when it has one. */
  webmcpTrialToken: import.meta.env.VITE_WEBMCP_TRIAL_TOKEN,
  /** Screens cross-fade (decision 522); the screens harness turns it off. */
  viewTransitions: true,
  /** The service worker (decision 524); `VITE_SERVICE_WORKER=off` builds one that removes itself. */
  serviceWorker: import.meta.env.VITE_SERVICE_WORKER !== "off",
};

/** The API, with the changes the outbox keeps going through it (decision 484). */
export const api = withOutbox(createApi(config.apiUrl), { api: config.apiUrl, send: network });
