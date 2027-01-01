/** The demo API's answers for Membership and its parts: the account, who the member is, what is theirs. */

import type { MembershipApi } from "../../src/api/membership.ts";
import { ApiError } from "../../src/api.ts";
import * as F from "../fixtures.ts";
import { data, fail, ok, state } from "../state.ts";

export const membershipDemo: MembershipApi = {
  dataRequests: () => ok({ requests: state === "empty" ? [] : F.DATA_REQUESTS }),
  askDataRequest: () => ok(F.DATA_REQUESTS[0] as (typeof F.DATA_REQUESTS)[number]),
  exportPlan: () => ok(F.EXPORT_PLAN),
  exportUrl: (part) => `/screens-media/${part}.zip`,
  librarianRuns: () =>
    data(F.LIBRARIAN_RUNS, {
      runs: [],
      last30Days: {
        runs: 0,
        items: 0,
        support: null,
        unsupported: 0,
      },
    }),
  memories: () => data({ memories: F.OWNER_MEMORIES }, { memories: [] }),
  addMemory: () => fail(),
  updateMemory: () => fail(),
  deleteMemory: () => fail(),
  // The member's Librarian is resting (`member`): the one line a member sees of fair use.
  membership: () =>
    state === "member"
      ? ok({ ...F.MEMBERSHIP, rest: { until: Date.UTC(2027, 0, 1) } })
      : data(F.MEMBERSHIP, F.MEMBERSHIP),
  updateMembership: () => ok(F.MEMBERSHIP),
  leave: () => fail(),
  accountEmail: () =>
    ok(
      state === "empty"
        ? { email: null, verified: false, pending: null }
        : state === "member"
          ? { ...F.ACCOUNT_EMAIL, pending: "david@new.example.com" }
          : F.ACCOUNT_EMAIL,
    ),
  changeEmail: () => fail(),
  confirmEmail: () => ok({ email: F.ACCOUNT_EMAIL.email as string }),
  // The admin's two passkeys (`ready`); a member's two passkeys and Google account (`member`); a
  // new member's one passkey, which cannot be removed (`empty`); a member who signs in with
  // Google alone (`google`).
  signInWays: () =>
    ok(
      state === "empty"
        ? {
            ...F.SIGN_IN_WAYS,
            passkeys: F.SIGN_IN_WAYS.passkeys.slice(0, 1),
            googleOffered: true,
          }
        : state === "member"
          ? { ...F.SIGN_IN_WAYS, google: F.GOOGLE_WAY, googleOffered: true }
          : state === "google"
            ? { passkeys: [], google: F.GOOGLE_WAY, googleOffered: true, check: "google" as const }
            : F.SIGN_IN_WAYS,
    ),
  // An account that signs in with Google alone confirms with Google before a change.
  addPasskey: () =>
    state === "google"
      ? Promise.reject(
          new ApiError(403, "Continue with Google again to change the ways you sign in."),
        )
      : fail(),
  removePasskey: () => fail(),
  // Two extensions connected, the newest first; none for a new member.
  extensionConnections: () => ok({ connections: state === "empty" ? [] : F.EXTENSION_CONNECTIONS }),
  disconnectExtension: () => ok({ connections: F.EXTENSION_CONNECTIONS.slice(1) }),
  assistantConnections: () => ok({ connections: state === "empty" ? [] : F.ASSISTANT_CONNECTIONS }),
  disconnectAssistant: () => ok({ connections: F.ASSISTANT_CONNECTIONS.slice(1) }),
  removeGoogle: () => fail(),
  myInvites: () => ok(state === "empty" ? { invites: [], left: 3 } : F.MY_INVITES),
  sendInvite: () => fail(),
  withdrawInvite: () => fail(),
  membershipCard: () => ok(F.MEMBERSHIP_CARD),
  interests: () => ok({ interests: state === "empty" ? [] : F.INTERESTS }),
  correctInterest: () => fail(),
};
