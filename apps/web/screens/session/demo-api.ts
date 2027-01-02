/** The demo API's answers for who is signed in, and the ways in and out. */

import type { SessionApi } from "../../src/api/session.ts";
import { ApiError } from "../../src/api.ts";
import { PASSKEY_NOT_USED } from "../../src/failures.ts";
import { sessionEnded } from "../../src/session-end.ts";
import * as F from "../fixtures.ts";
import { fail, ok, state } from "../state.ts";

/** A screen ends the session while the app is open by raising this. */
export const END_SESSION = "screens:end-session";
let ended = false;
globalThis.window?.addEventListener(END_SESSION, () => {
  ended = true;
  void sessionEnded("change");
});

export const sessionDemo: SessionApi = {
  me: () =>
    ok(
      ended || state === "signed-out" || state === "leaving"
        ? null
        : { id: "u1", name: "David", admin: state !== "member" && state !== "google" },
    ),
  announcement: () => ok(localStorage.getItem("screens.message") ? F.ANNOUNCEMENT : null),
  putAnnouncementAway: () => {
    localStorage.removeItem("screens.message");
    return ok(null);
  },
  setup: () => ok(F.SETUP),
  health: () => ok({ status: "ok", commit: "demo", environment: "local" }),
  // An invitation makes a new account; `#invite=demo-account` is a link back into one.
  inviteLink: () => ok({ account: window.location.hash.endsWith("-account") ? "David" : null }),
  register: () => fail(),
  recover: () => ok(undefined),
  signUp: () => ok(undefined),
  // The admin turned signing in with Google on, so the card and the invite page offer it. The
  // password is there only while the App Store's reviewer has a way in (`?review`), and
  // nobody can sign up on `?invited-only`.
  signInOffer: () =>
    ok({
      google: true,
      password: window.location.search === "?review",
      signUp: !["?closed", "?invited-only"].includes(window.location.search),
    }),
  reviewSignIn: () => fail(),
  googleStart: () => fail(),
  signIn: () =>
    state === "leaving"
      ? Promise.reject(
          new ApiError(
            409,
            "You deleted this account. It will be gone for good on 8 January 2027. Until then you can keep it.",
          ),
        )
      : // The prompt was closed.
        Promise.reject(new ApiError(400, PASSKEY_NOT_USED)),
  signOut: () => ok(undefined),
};
