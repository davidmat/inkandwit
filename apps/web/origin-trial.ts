import type { Plugin } from "vite";

/**
 * Puts the token of Chrome's WebMCP origin trial into the page (decision 323). It stands in the
 * page itself, and not in a script's work, so that the watch can read there when it ends
 * (`scripts/trial-token.ts`, decision 1865). Without a token the page carries none.
 */
export function originTrialPlugin(): Plugin {
  let token = "";
  return {
    name: "library-origin-trial",
    configResolved(config) {
      token = (config.env.VITE_WEBMCP_TRIAL_TOKEN ?? "").trim();
    },
    transformIndexHtml: () =>
      token
        ? [
            {
              tag: "meta",
              attrs: { "http-equiv": "origin-trial", content: token },
              injectTo: "head-prepend" as const,
            },
          ]
        : [],
  };
}
