/**
 * Request and response shapes of routes whose bodies are not a library entity: sign-in, the
 * queries of list routes, and small answers. With the entities in the other modules they make up
 * the API contract (`./contract.ts`, decision 204).
 */
import { z } from "zod";
import { boundedRecord } from "./bounded";
import { RelationType } from "./knowledge";
import { AcquisitionState } from "./librarian";

/** Every error answer: what went wrong, and for an invalid request the issues found. */
export const ApiError = z.object({
  error: z.string(),
  issues: z.array(z.unknown()).optional(),
});
export type ApiError = z.infer<typeof ApiError>;

/**
 * Body of `POST /auth/register/options`: the invite and the name to register under. A link that
 * names an account (a passkey link, a recovery link) needs no name: the account keeps its own.
 */
export const RegisterOptionsRequest = z.object({
  token: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(100).optional(),
});
export type RegisterOptionsRequest = z.infer<typeof RegisterOptionsRequest>;

/** A WebAuthn challenge: its id and the options for the browser's passkey prompt. */
export const PasskeyChallenge = z.object({
  challengeId: z.string(),
  options: z.record(z.string(), z.unknown()),
  name: z.string().optional(),
});
export type PasskeyChallenge = z.infer<typeof PasskeyChallenge>;

/** Body of `POST /auth/sign-in/verify`: the browser's answer to a challenge. */
export const PasskeyVerifyRequest = z.object({
  challengeId: z.string().max(100),
  // A WebAuthn response has a handful of fields; anyone may send one, so it is bounded (#252).
  response: boundedRecord(z.unknown(), 20),
});
export type PasskeyVerifyRequest = z.infer<typeof PasskeyVerifyRequest>;

/**
 * Query of the two sign-in steps. `verify=user` asks the passkey to check who is using it (a
 * fingerprint, a face or a PIN), and refuses an answer that did not: the step before the admin
 * portal (decision 776). Without it a passkey may answer with presence alone. `keep=account`, on
 * the second step, reopens an account its member deleted, while that can still be undone.
 */
export const SignInQuery = z.object({
  verify: z.literal("user").optional(),
  keep: z.literal("account").optional(),
});

/** Body of `POST /auth/register/verify`. */
export const RegisterVerifyRequest = PasskeyVerifyRequest.extend({
  name: z.string().trim().min(1).max(100).optional(),
});
export type RegisterVerifyRequest = z.infer<typeof RegisterVerifyRequest>;

/** Query of `POST /uploads`: the file's name. The body is the file. */
export const UploadQuery = z.object({ name: z.string().min(1).max(300) });

/** Query of `DELETE /items/:id`: `true` deletes an item already in Deleted for good. */
export const DeleteItemQuery = z.object({ permanently: z.enum(["true", "false"]).optional() });

/** Query of `GET /collections`: with `for`, up to three Collections that fit the item. */
export const CollectionQuery = z.object({
  for: z.string().optional(),
  title: z.string().optional(),
});

/** Query of the lists paged by a `before` cursor (activity, Bulletin). */
export const PageQuery = z.object({ before: z.string().optional() });

/** Query of `GET /acquisitions`. */
export const AcquisitionQuery = z.object({ state: AcquisitionState.optional() });

/** Query of `GET /changes`. */
export const ChangesQuery = z.object({
  cursor: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});

/** Body of `GET /relation-types`. */
export const RelationTypeList = z.object({ relationTypes: z.array(RelationType) });
export type RelationTypeList = z.infer<typeof RelationTypeList>;

/** Body of `POST /admin/ai/websearch/try`. */
export const WebSearchTry = z.object({ query: z.string().trim().min(2).max(300) });
export type WebSearchTry = z.infer<typeof WebSearchTry>;
