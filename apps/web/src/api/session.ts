/** The calls of the API for who is signed in, and the ways in and out. */
import { ApiError, unwrap } from "@library/api-client";
import {
  type Announcement,
  AnnouncementState,
  type GoogleStart,
  GoogleStarted,
  Health,
  InviteLink,
  Me,
  Setup,
  SignInOffer,
} from "@library/schema";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { ANSWER_WAIT_MS } from "../offline-rules";
import { type Core, json, passkeyStep } from "./core";

export interface SessionApi {
  me(): Promise<Me | null>;
  /**
   * Whether this browser has passkeys at all, so the card and an invitation can say so before
   * anything is pressed. Stand-in APIs can leave it out: a browser is taken to have them.
   */
  passkeysWork?(): boolean;
  /** Where the Chrome extension and the connector for an assistant are found (decision 848). */
  setup(): Promise<Setup>;
  /**
   * The admin's message to every member that is not put away yet; null when there is none. An
   * answer that takes long is given up, so that the call does not hold up what the page asks for
   * (a browser sends six at once to one address over HTTP/1.1).
   */
  announcement(): Promise<Announcement | null>;
  /** Puts it away, and answers with the next one. */
  putAnnouncementAway(id: string): Promise<Announcement | null>;
  /** The API's commit and environment (`GET /health`). */
  health(): Promise<Health>;
  /**
   * What an invite link is for: a new account (`account` is null), or one more passkey for the
   * account it names, as a recovery link is. Fails with status 403 for a link that works no more.
   */
  inviteLink(inviteToken: string): Promise<InviteLink>;
  /** Makes a passkey with an invite link. `name` is the new account's; a link that names an
   * account takes none. */
  register(inviteToken: string, name?: string): Promise<Me>;
  /**
   * Asks for a link back into the account with this address. The answer is the same for every
   * address, so it says nothing about whether a message left.
   */
  recover(email: string): Promise<void>;
  /**
   * Asks for a link that makes an account for this address (decision 1254). The answer is the same
   * for every address; it fails while sign-up is closed or full.
   */
  signUp(email: string): Promise<void>;
  /** What the sign-in card offers beside a passkey. Needs no session. */
  signInOffer(): Promise<SignInOffer>;
  /** Signs in to the demo account of the App Store's reviewer (decision 1252). */
  reviewSignIn(username: string, password: string): Promise<Me>;
  /**
   * Begins a round trip to Google (decision 816) and answers the address at Google to send the
   * browser to. Google sends it back to the API, which sends it on to this app with what came of
   * it in `?google=` (`googleOutcome`). `add` fails with an `ApiError` of status 403 without a
   * recent check, as a passkey does.
   */
  googleStart(start: GoogleStart): Promise<string>;
  /**
   * Signs in with a passkey. `verifyUser` asks the passkey to check who is using it (fingerprint,
   * face or PIN) and fails when it did not: the step before the admin portal (decision 776).
   * `keepAccount` takes back the member's own deletion of the account, which signing in alone
   * answers with an `ApiError` of status 409 and the day it is deleted.
   */
  signIn(options?: { verifyUser?: boolean; keepAccount?: boolean }): Promise<Me>;
  signOut(): Promise<void>;
}

export const sessionApi = ({ client, webauthn }: Core): SessionApi => ({
  async me() {
    try {
      return Me.parse(await unwrap(client.GET("/me")));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  passkeysWork() {
    return webauthn.supported?.() !== false;
  },
  async setup() {
    return Setup.parse(await unwrap(client.GET("/setup")));
  },
  async announcement() {
    const signal = AbortSignal.timeout(ANSWER_WAIT_MS);
    return AnnouncementState.parse(await unwrap(client.GET("/announcement", { signal })))
      .announcement;
  },
  async putAnnouncementAway(seen) {
    return AnnouncementState.parse(
      await unwrap(client.PUT("/announcement/seen", { body: { id: seen } })),
    ).announcement;
  },
  async health() {
    return Health.parse(await unwrap(client.GET("/health")));
  },
  async inviteLink(token) {
    return InviteLink.parse(await unwrap(client.POST("/auth/register/link", { body: { token } })));
  },
  async register(token, name) {
    const { challengeId, options } = await unwrap(
      client.POST("/auth/register/options", { body: { token, ...(name ? { name } : {}) } }),
    );
    const response = await passkeyStep(webauthn, () =>
      webauthn.startRegistration({
        optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
      }),
    );
    return Me.parse(
      await unwrap(
        client.POST("/auth/register/verify", {
          body: {
            challengeId,
            response: response as unknown as Record<string, unknown>,
            ...(name ? { name } : {}),
          },
        }),
      ),
    );
  },
  async recover(email) {
    await unwrap(client.POST("/auth/recover", { body: { email } }));
  },
  async signUp(email) {
    await unwrap(client.POST("/auth/sign-up", { body: { email } }));
  },
  async signInOffer() {
    return SignInOffer.parse(await unwrap(client.GET("/auth/ways")));
  },
  async reviewSignIn(username, password) {
    return Me.parse(
      await unwrap(client.POST("/auth/review/sign-in", { body: { username, password } })),
    );
  },
  async googleStart(start) {
    const started = await unwrap(client.POST("/auth/google/start", { body: json(start) }));
    return GoogleStarted.parse(started).url;
  },
  async signIn({ verifyUser = false, keepAccount = false } = {}) {
    const params = {
      query: {
        ...(verifyUser ? { verify: "user" as const } : {}),
        ...(keepAccount ? { keep: "account" as const } : {}),
      },
    };
    const { challengeId, options } = await unwrap(client.POST("/auth/sign-in/options", { params }));
    const response = await passkeyStep(webauthn, () =>
      webauthn.startAuthentication({
        optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON,
      }),
    );
    return Me.parse(
      await unwrap(
        client.POST("/auth/sign-in/verify", {
          params,
          body: { challengeId, response: response as unknown as Record<string, unknown> },
        }),
      ),
    );
  },
  async signOut() {
    await unwrap(client.POST("/auth/sign-out"));
  },
});
