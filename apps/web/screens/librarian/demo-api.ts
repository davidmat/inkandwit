/** The demo API's answers for Chat, the Bulletin and the activity log. */

import { ACTIVITY_TARGETS, type Card } from "@library/schema";
import type { LibrarianApi } from "../../src/api/librarian.ts";
import { ApiError } from "../../src/api.ts";
import { NOT_THERE } from "../../src/failures.ts";
import * as F from "../fixtures.ts";
import { data, fail, never, ok } from "../state.ts";

/** The cards the board reported as seen: the next reading of the Bulletin has them seen. */
const seenCards = new Set<string>();

const boardCards = (): Card[] =>
  [F.QUOTED_CARD, ...F.CARDS].map((c) =>
    c.state === "new" && seenCards.has(c.id) ? { ...c, state: "seen" } : c,
  );

export const librarianDemo: LibrarianApi = {
  activity: (_before, only = {}) =>
    data(
      {
        activities: F.ACTIVITY.filter(
          (a) =>
            (!only.role || a.role === only.role) &&
            (!only.about ||
              (only.about === "library"
                ? !Object.values(ACTIVITY_TARGETS).flat().includes(a.targetType)
                : ACTIVITY_TARGETS[only.about].includes(a.targetType))),
        ),
        next: null,
      },
      { activities: [], next: null },
    ),
  undo: () => fail(),
  bulletin: (options) =>
    data(
      { cards: options?.history ? F.PAST_CARDS : boardCards(), next: null },
      { cards: [], next: null },
    ),
  markCardsSeen: (ids) => {
    const fresh = boardCards().filter((c) => c.state === "new" && ids.includes(c.id));
    for (const c of fresh) seenCards.add(c.id);
    return ok({ seen: fresh.length });
  },
  actOnCard: () => fail(),
  dismissCard: () => fail(),
  card: (id) => {
    const card = [...boardCards(), ...F.PAST_CARDS].find((c) => c.id === id);
    return card ? ok(card) : Promise.reject(new ApiError(404, NOT_THERE));
  },
  chat: () => data({ messages: F.CHAT, keepDays: 7 }, { messages: [], keepDays: 7 }),
  // A question that is refused, and one whose answer stopped on the way (#918, #919).
  sendChat: (body) =>
    body === F.ASKED_WHILE_RESTING
      ? Promise.reject(new ApiError(429, F.RESTING))
      : ok(F.chatSent(body)),
  // An answer being written stays as it is: the screen shows the Librarian at work.
  followAnswer: () => never(),
  saveAnswer: () => fail(),
};
