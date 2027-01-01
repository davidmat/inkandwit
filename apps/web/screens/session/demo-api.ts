/** The demo API's answers for who is signed in, and the ways in and out. */

import type { SessionApi } from "../../src/api/session.ts";
import { ApiError } from "../../src/api.ts";
import * as F from "../fixtures.ts";
import { fail, ok, state } from "../state.ts";

export const sessionDemo: SessionApi = {
  me: () =>
    ok(
      state === "signed-out" || state === "leaving"
        ? null
        : { id: "u1", name: "David", admin: state !== "member" && state !== "google" },
    ),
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
      signUp: window.location.search !== "?invited-only",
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
      : fail(),
  signOut: () => ok(undefined),
};
