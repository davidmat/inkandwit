/** The demo API's answers for the Encyclopedia's pages and the comments on them. */

import type { EncyclopediaApi } from "../../src/api/encyclopedia.ts";
import * as F from "../fixtures.ts";
import { data, fail, ok } from "../state.ts";

export const encyclopediaDemo: EncyclopediaApi = {
  encyclopedia: () => data(F.ENCYCLOPEDIA, { kinds: [], topics: [], recent: [], total: 0 }),
  pageKinds: () => ok({ kinds: [] }),
  pages: () => data({ pages: F.PAGES, next: null }, { pages: [], next: null }),
  page: (id) =>
    data(id === F.TOPIC_PAGE.id ? F.TOPIC_PAGE : F.PAGE, {
      ...F.PAGE,
      body: "",
      citations: [],
      links: [],
      comments: [],
    }),
  commentOnPage: () => fail(),
  replyToComment: () => fail(),
  openedPage: async () => {},
};
