/**
 * An account's e-mail address and a member's invitations (milestone 19, criteria 6 and 7;
 * docs/accounts.md). The address is a verified contact, never the account's key (decision 764):
 * it is set from an invitation that was e-mailed to it, or through a confirmation link.
 */
import { z } from "zod";

/** An e-mail address as an account keeps one: trimmed and in lower case, so one address is one. */
export const EmailAddress = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@.<>(),;:"\\]{2,}$/);
export type EmailAddress = z.infer<typeof EmailAddress>;

/** Days an invitation stays open. */
export const INVITE_DAYS = 14;
/** Hours a confirmation link for an address works. */
export const EMAIL_CONFIRM_HOURS = 24;
/**
 * Minutes after a passkey checked who is using it (a fingerprint, a face or a PIN) during which a
 * member can ask to change their address. Later, or after a passkey that only showed someone was
 * there, the web app asks for the passkey again first: the address is where a lost account is
 * recovered.
 */
export const EMAIL_CHANGE_FRESH_MINUTES = 10;
/**
 * The most messages one account can have sent to addresses it types, in any 24 hours: invitations
 * (one withdrawn comes back to the supply, and still counts here) and confirmation links. They
 * keep a member from using the app to fill a stranger's mailbox.
 */
export const INVITATIONS_A_DAY = 10;
export const EMAIL_LINKS_A_DAY = 5;

/** Answer of `GET /membership/email` and of asking for a change. */
export const AccountEmail = z.object({
  /** The account's address; null for an account made before one was asked for. */
  email: z.string().nullable(),
  /** Whether the member has shown that the address is theirs. */
  verified: z.boolean(),
  /** An address whose confirmation link has been sent and not yet opened. */
  pending: z.string().nullable(),
});
export type AccountEmail = z.infer<typeof AccountEmail>;

/** Body of `POST /membership/email`: the address to send a confirmation link to. */
export const ChangeEmail = z.object({ email: EmailAddress });
export type ChangeEmail = z.infer<typeof ChangeEmail>;

/** Body of `POST /auth/email/confirm`: the token of a confirmation link. */
export const ConfirmEmail = z.object({ token: z.string().min(20).max(200) });
export type ConfirmEmail = z.infer<typeof ConfirmEmail>;

/** Answer of `POST /auth/email/confirm`: the address the account now has. */
export const EmailConfirmed = z.object({ email: z.string() });
export type EmailConfirmed = z.infer<typeof EmailConfirmed>;

export const MyInviteState = z.enum(["open", "used", "expired", "withdrawn"]);
export type MyInviteState = z.infer<typeof MyInviteState>;

/** An invitation a member sent. Its link exists only in the e-mail. */
export const MyInvite = z.object({
  id: z.string(),
  email: z.string(),
  createdAt: z.number(),
  expiresAt: z.number(),
  state: MyInviteState,
});
export type MyInvite = z.infer<typeof MyInvite>;

/** Answer of `GET /invites` and of every change to it: the member's invitations, newest first. */
export const MyInvites = z.object({
  invites: z.array(MyInvite),
  /** How many more the member can send now. One that expired or was withdrawn comes back. */
  left: z.number().int().nonnegative(),
});
export type MyInvites = z.infer<typeof MyInvites>;

/** Body of `POST /invites`. */
export const SendInvite = z.object({ email: EmailAddress });
export type SendInvite = z.infer<typeof SendInvite>;

/** The largest monthly allowance an admin can give one member, in euros. */
export const ALLOWANCE_MAX_EUR = 1_000;

/** The limits on membership an admin sets in the portal. */
export const MemberLimits = z.object({
  /** No invitation is made, and no account, once members and open invitations reach this. */
  memberCeiling: z.number().int().min(1).max(10_000),
  /** Invitations a new member starts with. */
  newMemberInvites: z.number().int().min(0).max(100),
});
export type MemberLimits = z.infer<typeof MemberLimits>;

export const MEMBER_LIMIT_DEFAULTS: MemberLimits = { memberCeiling: 25, newMemberInvites: 3 };

/** The most an admin can let one member keep in files, in gigabytes. */
export const STORAGE_MAX_GB = 10_000;

/**
 * Fair use, as an admin sets it in the portal (decisions 767 and 840). Amounts are euros a month.
 * A member is shown none of it: see `LibrarianRest` in `librarian.ts`.
 */
export const FairUse = z.object({
  /** The allowance a new member starts with. The admin changes a member's own in the portal. */
  newMemberAllowanceEur: z.number().min(0).max(ALLOWANCE_MAX_EUR),
  /** What everyone together may spend in a month. From there every account is as at 100%. */
  ceilingEur: z.number().min(0).max(100_000),
  /** Saves a member may make in a UTC day. */
  dailySaves: z.number().int().min(0).max(100_000),
  /** Posts read from X for one member in a UTC day. */
  dailyXPosts: z.number().int().min(0).max(100_000),
  /**
   * What one member may keep in files, in gigabytes (decision 870). At it a new large file waits:
   * an upload, a file behind a link, a transcript's audio, a capture's picture. Links still save.
   */
  storageGb: z.number().min(0).max(STORAGE_MAX_GB),
});
export type FairUse = z.infer<typeof FairUse>;

export const FAIR_USE_DEFAULTS: FairUse = {
  newMemberAllowanceEur: 10,
  ceilingEur: 150,
  dailySaves: 300,
  dailyXPosts: 200,
  storageGb: 10,
};

/** The most invitations an admin can leave a member with. */
export const INVITES_LEFT_MAX = 100;

/**
 * Days an invite that nobody used is kept after it expired or was withdrawn, with the address it
 * was for (decision 812). The cron step `removals` deletes it then.
 */
export const UNUSED_INVITE_DAYS = 30;

/**
 * Requests for an invitation, from the form on the landing page (decision 810). One is kept until
 * the admin answers it, and for this many days at most.
 */
export const REQUEST_DAYS = 90;
/** The most requests that wait at once: past it the form takes none, as when it is closed. */
export const REQUESTS_WAITING_MAX = 100;
/** The most characters of the line a person may add to their request. */
export const REQUEST_WORDS_MAX = 200;

/** What the form on the landing page sends: an address, and a line about its sender if they wish. */
export const InviteRequestForm = z.object({
  email: EmailAddress,
  words: z.string().trim().max(REQUEST_WORDS_MAX).optional(),
});
export type InviteRequestForm = z.infer<typeof InviteRequestForm>;

/**
 * What a link to `/register` is for (`POST /auth/register/link`): a new account, or one more
 * passkey for the account it names (a passkey link or a recovery link, decisions 578 and 813).
 */
export const InviteLinkRequest = z.object({ token: z.string().min(1).max(200) });
export type InviteLinkRequest = z.infer<typeof InviteLinkRequest>;
export const InviteLink = z.object({
  /** The name of the account the link adds a passkey to; null when it makes a new account. */
  account: z.string().nullable(),
  /** The link was asked for by the person themself, without an invitation (decision 1254). */
  signUp: z.literal(true).optional(),
});
export type InviteLink = z.infer<typeof InviteLink>;

/** Minutes a recovery link works (milestone 19, criterion 10). */
export const RECOVERY_MINUTES = 60;

/**
 * Days after a recovery during which the passkey made with the link opens the account but removes
 * no other way in and leaves the address as it is (decision 1084).
 */
export const RECOVERY_HOLD_DAYS = 7;

/** Body of `POST /auth/recover`: the address of the account to get back into. */
export const RecoverRequest = z.object({ email: EmailAddress });
export type RecoverRequest = z.infer<typeof RecoverRequest>;
/** Its answer, the same for every address: whether a message leaves is not said. */
export const RecoverAnswer = z.object({ ok: z.literal(true) });
export type RecoverAnswer = z.infer<typeof RecoverAnswer>;

/**
 * Minutes after a passkey checked who is using it during which a member can add or remove a way
 * to sign in. Later the web app asks for the passkey again first, as for the e-mail address.
 */
export const WAYS_FRESH_MINUTES = 10;
/** The most passkeys a member adds to an account in Membership. */
export const PASSKEYS_MAX = 20;
/**
 * How many more a link can add: a link back into the account, or a passkey link the owner makes
 * by hand. The room is kept for a way back in, so that an account whose twenty are all lost, or
 * were all added by somebody else, is not shut for good; and it is bounded, so that links cannot
 * add without end.
 */
export const PASSKEYS_BY_LINK = 5;

/** The longest name an account can have; the forms that ask for it share it. */
export const ACCOUNT_NAME_MAX = 100;

/** A passkey of the account, as Membership lists it. */
export const Passkey = z.object({
  /** The credential's id, as the browser knows it. */
  id: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  /** Whether its maker says it is kept in a passkey manager and so reaches other devices. */
  synced: z.boolean(),
  /** Whether the session that asks began with it, so its member can tell it from the others. */
  current: z.boolean().default(false),
});
export type Passkey = z.infer<typeof Passkey>;

/** The Google account that opens this account, as Membership shows it. */
export const GoogleWay = z.object({
  /** The address Google showed for it, so its member can tell which one it is; null if none. */
  label: z.string().nullable(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
});
export type GoogleWay = z.infer<typeof GoogleWay>;

/** Answer of `GET /membership/ways` and of every change to it: the account's ways to sign in. */
export const SignInWays = z.object({
  passkeys: z.array(Passkey),
  /** The Google account that signs in to this account; null when none does. */
  google: GoogleWay.nullable(),
  /** Whether signing in with Google is on, so that one can be added. */
  googleOffered: z.boolean(),
  /**
   * What a change asks for first, in the last ten minutes: the passkey while the account has
   * one, and Google only for an account that signs in with nothing else (decision 817).
   */
  check: z.enum(["passkey", "google"]),
});
export type SignInWays = z.infer<typeof SignInWays>;

/** Answer of `GET /auth/ways`: what the sign-in card offers beside a passkey. */
export const SignInOffer = z.object({
  google: z.boolean(),
  /** Whether Apple's reviewer can sign in with a password now (decision 1252). */
  password: z.boolean(),
  /** Whether anybody can make an account now: it is open and has room (decisions 1254 and 1365). */
  signUp: z.boolean(),
});
export type SignInOffer = z.infer<typeof SignInOffer>;

/** Minutes a link of open sign-up works (decision 1254). */
export const SIGN_UP_MINUTES = 60;

/** Body of `POST /auth/sign-up`: the address of whoever wants an account. */
export const SignUpRequest = z.object({ email: EmailAddress });
export type SignUpRequest = z.infer<typeof SignUpRequest>;
/** Its answer, the same for every address. */
export const SignUpAnswer = z.object({ ok: z.literal(true) });
export type SignUpAnswer = z.infer<typeof SignUpAnswer>;

/** Open sign-up as an admin sets it in the portal: whether anybody can make an account, and how many. */
export const SignUpSettings = z.object({
  open: z.boolean(),
  /** Accounts there may be that were made this way, those on their way out included. */
  ceiling: z.number().int().min(0).max(10_000),
  /** Messages with a link that go out in 24 hours. */
  aDay: z.number().int().min(0).max(1_000),
  /** The monthly allowance such an account starts with, in euros. */
  allowanceEur: z.number().min(0).max(ALLOWANCE_MAX_EUR),
});
export type SignUpSettings = z.infer<typeof SignUpSettings>;

export const SIGN_UP_DEFAULTS: SignUpSettings = {
  open: false,
  ceiling: 50,
  aDay: 20,
  allowanceEur: 1,
};

/** The one user name there is: the demo account's, for whoever reviews the iPhone app. */
export const REVIEW_USERNAME = "app-review";
export const ReviewSignIn = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});
export type ReviewSignIn = z.infer<typeof ReviewSignIn>;

/** What a round trip to Google is for (decision 816). */
export const GOOGLE_PURPOSES = ["sign-in", "register", "add", "check"] as const;
export type GooglePurpose = (typeof GOOGLE_PURPOSES)[number];

/**
 * Body of `POST /auth/google/start`. The answer is the address at Google to send the browser
 * to; Google sends it back to the API, which sends it on to the web app with what came of it.
 */
export const GoogleStart = z.object({
  purpose: z.enum(GOOGLE_PURPOSES),
  /** `register`: the invite's token, and the name the new account gets. */
  token: z.string().min(1).max(200).optional(),
  name: z.string().trim().min(1).max(100).optional(),
  /** `sign-in`: the hand-off the page was asked to go on to, as its address has it. */
  continue: z.string().max(2000).optional(),
  /** `sign-in`: a member who deleted their account signs in to keep it. */
  keepAccount: z.boolean().optional(),
});
export type GoogleStart = z.infer<typeof GoogleStart>;
export const GoogleStarted = z.object({ url: z.string() });
export type GoogleStarted = z.infer<typeof GoogleStarted>;

/**
 * What came of a round trip to Google, as the web app reads it from `?google=` on the page the
 * API sends the browser back to. The app shows its own sentence for each; nothing else is read
 * from the address but the day in `until`.
 */
export const GOOGLE_OUTCOMES = [
  /** Sign-in: no account is opened by this Google account. */
  "unknown",
  /** Sign-in: the account is paused. */
  "paused",
  /** Sign-in: the account was closed by the admin and will be deleted on `until`. */
  "closed",
  /** Sign-in: its member deleted the account, and can keep it until `until`. */
  "deleted",
  /** A new account: the invite no longer works. */
  "invite",
  /** A new account: this Google account opens an account already, which is now signed in. */
  "member",
  /** Membership: Google was added as a way to sign in. */
  "added",
  /** Membership: this Google account opens another account. */
  "taken",
  /** Membership: confirmed with Google, so a change can be made for ten minutes. */
  "checked",
  /** Membership: another Google account than the one that opens this account was chosen. */
  "other",
  /** Signing in with Google is off. */
  "off",
  /** Anything else: the round trip was given up, took too long, or Google refused. */
  "failed",
] as const;
export type GoogleOutcome = (typeof GOOGLE_OUTCOMES)[number];

/**
 * What a member is told at the door of an account that is not open. One place for the API, which
 * answers a passkey with it, and the web app, which says it after a round trip to Google (#942).
 * `until` is the day its deletion is for, in words; `help` the page that says whom to ask, since
 * only whoever looks after Ink & Wit can open an account again.
 */
export function notOpenWords(
  how: "paused" | "closed" | "deleted",
  { until, help }: { until: string | null; help: string },
): string {
  if (how === "paused") return `This account is paused. Get help at ${help}.`;
  if (how === "closed")
    return `This account was closed${until ? ` and will be deleted on ${until}` : ""}. If that is a mistake, get help at ${help}.`;
  return `You deleted this account. ${until ? `It will be gone for good on ${until}. ` : ""}Until then you can keep it.`;
}
