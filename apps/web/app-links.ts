/**
 * Tells iOS which addresses of the web app the iPhone app opens itself (decision 1403), in the file
 * Apple fetches from every site an app names: `/.well-known/apple-app-site-association`. It is
 * written at build time, because it names the app by the owner's team, which is no part of this
 * public repository. A build without the team has no such file, and every link opens in the browser.
 */
import type { Plugin } from "vite";

export const APP_LINKS_PATH = "/.well-known/apple-app-site-association";

/**
 * The addresses the app has a screen for, in Apple's patterns: `?*` is one character or more. The
 * app reads the same ones in `apps/apple/InkAndWit/Links.swift`.
 */
export const PATHS = [
  "/items/?*",
  "/encyclopedia/?*",
  "/collections/?*",
  "/bulletin",
  "/chat",
] as const;

export function appLinks(team: string, app: string) {
  const id = `${team}.${app}`;
  return {
    applinks: { details: [{ appIDs: [id], components: PATHS.map((path) => ({ "/": path })) }] },
    // A text that is open in Safari on one device goes on in the app on another (Handoff).
    activitycontinuation: { apps: [id] },
  };
}

export function appLinksPlugin(env: NodeJS.ProcessEnv = process.env): Plugin {
  return {
    name: "library-app-links",
    apply: "build",
    generateBundle() {
      if (this.environment && this.environment.name !== "client") return;
      const { APPLE_TEAM_ID: team, APPLE_APP_ID: app } = env;
      if (!team || !app) return;
      this.emitFile({
        type: "asset",
        fileName: APP_LINKS_PATH.slice(1),
        source: `${JSON.stringify(appLinks(team, app), null, 2)}\n`,
      });
    },
  };
}
