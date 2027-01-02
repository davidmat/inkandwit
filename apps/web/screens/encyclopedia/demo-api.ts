/** The demo API's answers for the Encyclopedia's pages and the comments on them. */

import type { PageComment } from "@library/schema";
import type { EncyclopediaApi } from "../../src/api/encyclopedia.ts";
import * as F from "../fixtures.ts";
import { data, fail, ok } from "../state.ts";

export const encyclopediaDemo: EncyclopediaApi = {
  encyclopedia: () => data(F.ENCYCLOPEDIA, { kinds: [], topics: [], recent: [], total: 0 }),
  pageKinds: () => ok({ kinds: [] }),
  // One kind is a list with more behind it, as a library of some months has (#927).
  // A name is found by the starts of its words, as the API finds it (#932).
  pages: ({ kind, before, q } = {}) =>
    data(
      q
        ? {
            pages: F.PAGES.filter(
              (page) =>
                (!kind || page.kind === kind) &&
                ` ${page.title.toLowerCase()}`.includes(` ${q.toLowerCase()}`),
            ),
            next: null,
          }
        : kind
          ? {
              pages: before ? [] : F.PAGES.filter((page) => page.kind === kind),
              next: before ? null : "older",
            }
          : { pages: F.PAGES, next: null },
      { pages: [], next: null },
    ),
  page: (id) =>
    data(id === F.TOPIC_PAGE.id ? F.TOPIC_PAGE : F.PAGE, {
      ...F.PAGE,
      body: "",
      citations: [],
      links: [],
      comments: [],
    }),
  // The latest one is what the page says now; any other can be put back.
  pageVersion: (_id, revision) =>
    data(revision === F.PAGE.revision ? F.PAGE_NOW : F.PAGE_BEFORE, {
      ...F.PAGE_BEFORE,
      revision,
      body: "",
      citations: [],
      added: [],
      removed: [],
      withheld: true,
    }),
  restorePageVersion: () => ok(F.PAGE),
  // What was sent is kept, for the test that asks whether its passage is found again (#928).
  commentOnPage: (_id, comment) => {
    localStorage.setItem("screens.comment", JSON.stringify(comment));
    return ok(F.PAGE.comments[0] as PageComment);
  },
  replyToComment: () => fail(),
  openedPage: async () => {},
};
