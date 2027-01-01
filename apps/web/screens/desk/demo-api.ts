/** The demo API's answers for the Writing desk: pitches and drafts. */

import type { DeskApi } from "../../src/api/desk.ts";
import { ApiError } from "../../src/api.ts";
import { NO_ANSWER, NOT_THERE } from "../../src/failures.ts";
import * as F from "../fixtures.ts";
import { data, fail, ok } from "../state.ts";

export const deskDemo: DeskApi = {
  pitches: () => data({ pitches: F.PITCHES }, { pitches: [] }),
  dismissPitch: () => fail(),
  requestDraft: () => fail(),
  drafts: () => data({ drafts: F.DRAFTS }, { drafts: [] }),
  draft: (id) => {
    const draft = { ...(F.DRAFTS[0] as F.DraftT), id };
    // The version another device wrote, once this page's save was refused for it.
    if (localStorage.getItem("screens.draft") === "elsewhere" && id !== "dr9")
      Object.assign(draft, { body: "Written on the phone.", updatedAt: draft.updatedAt + 1 });
    return data(draft, draft);
  },
  createDraft: (made) =>
    ok({ ...(F.DRAFTS[0] as F.DraftT), ...made, topic: made.topic ?? "", id: "dr9" }),
  // A draft whose save fails, or that was changed elsewhere since it was read (#934).
  updateDraft: (id, { basedOn: _, ...words }) => {
    const answers = id === "dr9" ? null : localStorage.getItem("screens.draft");
    if (answers === "fails") return Promise.reject(new ApiError(500, NO_ANSWER));
    if (answers === "elsewhere") return Promise.reject(new ApiError(409, NOT_THERE));
    return ok({ ...(F.DRAFTS[0] as F.DraftT), ...(words as Partial<F.DraftT>), id });
  },
  deleteDraft: () => ok(undefined),
  publishDraft: () => fail(),
};
