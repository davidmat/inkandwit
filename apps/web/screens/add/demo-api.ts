/** The demo API's answers for Add and Search. */

import type { AddApi } from "../../src/api/add.ts";
import * as F from "../fixtures.ts";
import { data, ok } from "../state.ts";

export const addDemo: AddApi = {
  upload: () => ok({ id: "new", type: "pdf", status: "queued" }),
  save: () => ok({ id: "new", type: "article", status: "queued" }),
  // `loading` keeps the answer away, as every page's data.
  search: () => data({ results: F.SEARCH, meaning: true }, { results: [], meaning: true }),
  // A feed's own address, and a site's front page that names one (decision 851).
  checkLinks: (urls) =>
    ok({
      links: urls.map((url) => {
        const { pathname } = new URL(url);
        const self = /feed|rss|atom/.test(pathname);
        return {
          url,
          source:
            self || pathname === "/"
              ? {
                  kind: "feed",
                  label: "Feed",
                  title: self ? "Field Notes on Software" : "Ink & Switch",
                  settings: { address: self ? url : new URL("/feed.xml", url).href },
                  self,
                }
              : null,
          // One the library holds already (#881).
          ...(pathname === "/essays/local-first"
            ? { kept: { id: "a2", title: F.itemById("a2")?.title ?? null, shelf: "reading" } }
            : {}),
        };
      }),
    }),
};
