/** Set at build time (build.ts): the API and web app of the environment this build is for. */
declare const __API_URL__: string;
declare const __WEB_URL__: string;
/** Test builds only: the page UI's shadow root is open, so Playwright can reach it. */
declare const __OPEN_SHADOW__: boolean | undefined;

export const API_URL = __API_URL__;
export const WEB_URL = __WEB_URL__;
export const OPEN_SHADOW = typeof __OPEN_SHADOW__ !== "undefined" && __OPEN_SHADOW__ === true;
