/**
 * An `Api` that answers from the fixtures, for drawing every screen without a server. Each area of
 * the app answers its own calls, in the state `state.ts` reads.
 */
import type { Api } from "../src/api.ts";
import { waiting } from "../src/outbox.ts";
import { addDemo } from "./add/demo-api.ts";
import { deskDemo } from "./desk/demo-api.ts";
import { deviceDemo } from "./device/demo-api.ts";
import { encyclopediaDemo } from "./encyclopedia/demo-api.ts";
import { feedsDemo } from "./feeds/demo-api.ts";
import { librarianDemo } from "./librarian/demo-api.ts";
import { libraryDemo } from "./library/demo-api.ts";
import { membershipDemo } from "./membership/demo-api.ts";
import { readerDemo } from "./reader/demo-api.ts";
import { sessionDemo } from "./session/demo-api.ts";
import { REFUSALS, state } from "./state.ts";

/**
 * The outbox (decision 484) is the app's own storage with nothing behind it: a screen of what
 * waits to be sent fills it and asks for it with `localStorage["screens.outbox"]`. Nothing is
 * ever sent from here, so what waits goes on waiting.
 */
const queued = localStorage.getItem("screens.outbox") !== null;

/** The changes a library that takes none answers, each with the sentence of its own limit. */
const refusing: Partial<Api> =
  state === "refused"
    ? {
        save: () => Promise.reject(REFUSALS.day),
        upload: () => Promise.reject(REFUSALS.room),
        moveToShelf: () => Promise.reject(REFUSALS.moving),
        createHighlight: () => Promise.reject(REFUSALS.moving),
        addNote: () => Promise.reject(REFUSALS.moving),
      }
    : {};

export const demoApi: Api = {
  ...(queued
    ? {
        outbox: {
          signedIn: async () => {},
          send: async () => {},
          waitingCount: async () => (await waiting("u1")).length,
        },
      }
    : {}),
  ...sessionDemo,
  ...libraryDemo,
  ...addDemo,
  ...readerDemo,
  ...encyclopediaDemo,
  ...deskDemo,
  ...librarianDemo,
  ...feedsDemo,
  ...membershipDemo,
  ...deviceDemo,
  ...refusing,
};
