/** The calls of the API for Membership and its parts: the account, who the member is, what is theirs. */
import { unwrap } from "@library/api-client";
import {
  AccountEmail,
  type AskDataRequest,
  AssistantConnections,
  DataRequest,
  DataRequestList,
  EmailConfirmed,
  ExportPlan,
  ExtensionConnections,
  Interest,
  type InterestKind,
  InterestProfile,
  Leaving,
  LibrarianRunList,
  Membership,
  MembershipCard,
  type MembershipUpdate,
  MyInvites,
  type NewOwnerMemory,
  OwnerMemory,
  OwnerMemoryList,
  type OwnerMemoryUpdate,
  SignInWays,
} from "@library/schema";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { type Core, json, outlivesPage, passkeyStep } from "./core";

export interface MembershipApi {
  /** What the member asked about their data, with the answers (decision 966). */
  dataRequests(): Promise<DataRequestList>;
  askDataRequest(asked: AskDataRequest): Promise<DataRequest>;
  /** The archives that hold everything the library keeps (decision 965). */
  exportPlan(): Promise<ExportPlan>;
  /** Where one of them is downloaded from, for a link. */
  exportUrl(part: string): string;
  librarianRuns(): Promise<LibrarianRunList>;
  /** What the Librarian knows about the owner (decision 325). */
  memories(): Promise<OwnerMemoryList>;
  addMemory(body: NewOwnerMemory): Promise<OwnerMemory>;
  updateMemory(id: string, body: OwnerMemoryUpdate): Promise<OwnerMemory>;
  deleteMemory(id: string): Promise<void>;
  membership(): Promise<Membership>;
  membershipCard(): Promise<MembershipCard>;
  updateMembership(update: MembershipUpdate): Promise<Membership>;
  /**
   * Deletes the signed-in member's own account: it closes now and is gone for good after 30
   * days. `name` is the account's name, typed by the member.
   */
  leave(name: string): Promise<Leaving>;
  /** The account's e-mail address, whether it is confirmed, and one waiting to be. */
  accountEmail(): Promise<AccountEmail>;
  /**
   * Sends a confirmation link to an address. Fails with an `ApiError` of status 403 when no
   * passkey checked who is using the session in the last ten minutes: sign in again with
   * `verifyUser`, then retry.
   */
  changeEmail(email: string): Promise<AccountEmail>;
  /** Confirms an address with the token of its link. Needs no session. */
  confirmEmail(token: string): Promise<EmailConfirmed>;
  /** The account's ways to sign in: its passkeys. */
  signInWays(): Promise<SignInWays>;
  /**
   * Makes one more passkey for the account, on this device or in its passkey manager. Fails
   * with an `ApiError` of status 403 when no passkey checked who is using the session in the
   * last ten minutes: sign in again with `verifyUser`, then retry.
   */
  addPasskey(): Promise<SignInWays>;
  /** Removes a passkey while another way in remains; refused alike without a recent check. */
  removePasskey(id: string): Promise<SignInWays>;
  /** Removes the Google account that signs in to the account, while a passkey remains. */
  removeGoogle(): Promise<SignInWays>;
  /** The Chrome extensions and iPhone apps connected to the account, newest first (#240). */
  extensionConnections(): Promise<ExtensionConnections>;
  /** Disconnects one of them: its session ends. Answers the ones left. */
  disconnectExtension(id: string): Promise<ExtensionConnections>;
  /** The assistants connected to the account (decision 1493). */
  assistantConnections(): Promise<AssistantConnections>;
  /** Disconnects one: its next call is refused. Answers with the ones left. */
  disconnectAssistant(id: string): Promise<AssistantConnections>;
  /** The invitations the member sent, and how many more they can send. */
  myInvites(): Promise<MyInvites>;
  sendInvite(email: string): Promise<MyInvites>;
  withdrawInvite(id: string): Promise<MyInvites>;
  /** The learned interest profile. */
  interests(): Promise<InterestProfile>;
  /** Corrects (or with null, clears the correction of) one line of the profile. */
  correctInterest(kind: InterestKind, key: string, correction: number | null): Promise<Interest>;
}

export const membershipApi = ({ client, id, baseUrl, webauthn }: Core): MembershipApi => ({
  async dataRequests() {
    return DataRequestList.parse(await unwrap(client.GET("/membership/data-requests")));
  },
  async askDataRequest(asked) {
    return DataRequest.parse(
      await unwrap(client.POST("/membership/data-requests", { body: json(asked) })),
    );
  },
  async exportPlan() {
    return ExportPlan.parse(await unwrap(client.GET("/membership/export")));
  },
  exportUrl(part) {
    return `${baseUrl.replace(/\/$/, "")}/membership/export/archive?part=${encodeURIComponent(part)}`;
  },
  async librarianRuns() {
    return LibrarianRunList.parse(await unwrap(client.GET("/librarian/runs")));
  },
  async memories() {
    return OwnerMemoryList.parse(await unwrap(client.GET("/memories")));
  },
  async addMemory(body) {
    return OwnerMemory.parse(await unwrap(client.POST("/memories", { body: json(body) })));
  },
  async updateMemory(memoryId, body) {
    return OwnerMemory.parse(
      await unwrap(client.PATCH("/memories/{id}", { ...id(memoryId), body: json(body) })),
    );
  },
  async deleteMemory(memoryId) {
    await unwrap(client.DELETE("/memories/{id}", id(memoryId)));
  },
  async membership() {
    return Membership.parse(await unwrap(client.GET("/membership")));
  },
  async membershipCard() {
    return MembershipCard.parse(await unwrap(client.GET("/membership/card")));
  },
  async updateMembership(update) {
    return Membership.parse(
      await unwrap(
        client.PATCH("/membership", { body: json(update), keepalive: outlivesPage(update) }),
      ),
    );
  },
  async leave(name) {
    return Leaving.parse(await unwrap(client.POST("/membership/leave", { body: { name } })));
  },
  async accountEmail() {
    return AccountEmail.parse(await unwrap(client.GET("/membership/email")));
  },
  async changeEmail(email) {
    return AccountEmail.parse(await unwrap(client.POST("/membership/email", { body: { email } })));
  },
  async confirmEmail(token) {
    return EmailConfirmed.parse(
      await unwrap(client.POST("/auth/email/confirm", { body: { token } })),
    );
  },
  async signInWays() {
    return SignInWays.parse(await unwrap(client.GET("/membership/ways")));
  },
  async addPasskey() {
    const { challengeId, options } = await unwrap(client.POST("/membership/passkeys/options"));
    const response = await passkeyStep(webauthn, () =>
      webauthn.startRegistration({
        optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
      }),
    );
    return SignInWays.parse(
      await unwrap(
        client.POST("/membership/passkeys/verify", {
          body: { challengeId, response: response as unknown as Record<string, unknown> },
        }),
      ),
    );
  },
  async removePasskey(passkeyId) {
    return SignInWays.parse(
      await unwrap(client.DELETE("/membership/passkeys/{id}", id(passkeyId))),
    );
  },
  async removeGoogle() {
    return SignInWays.parse(await unwrap(client.DELETE("/membership/google")));
  },
  async extensionConnections() {
    return ExtensionConnections.parse(await unwrap(client.GET("/membership/extensions")));
  },
  async assistantConnections() {
    return AssistantConnections.parse(await unwrap(client.GET("/membership/assistants")));
  },
  async disconnectAssistant(connectionId) {
    return AssistantConnections.parse(
      await unwrap(client.DELETE("/membership/assistants/{id}", id(connectionId))),
    );
  },
  async disconnectExtension(connectionId) {
    return ExtensionConnections.parse(
      await unwrap(client.DELETE("/membership/extensions/{id}", id(connectionId))),
    );
  },
  async myInvites() {
    return MyInvites.parse(await unwrap(client.GET("/invites")));
  },
  async sendInvite(email) {
    return MyInvites.parse(await unwrap(client.POST("/invites", { body: { email } })));
  },
  async withdrawInvite(inviteId) {
    return MyInvites.parse(await unwrap(client.DELETE("/invites/{id}", id(inviteId))));
  },
  async interests() {
    return InterestProfile.parse(await unwrap(client.GET("/interests")));
  },
  async correctInterest(kind, key, correction) {
    return Interest.parse(
      await unwrap(client.PUT("/interests", { body: { kind, key, correction } })),
    );
  },
});
