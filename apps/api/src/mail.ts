/**
 * Account e-mail (decisions 766 and 809). Every message there is:
 *
 * - with a link that does something: an invite (`inviteMail`), a link to make an account
 *   (`signUpMail`), one that confirms an address (`confirmAddressMail`) and one that gets a member
 *   back into an account (`recoveryMail`);
 * - a notice that an account changed: its address (`addressChangedMail`), a way to sign in
 *   (`waysChangedMail`), an assistant that was connected (`assistantConnectedMail`) or that it was
 *   closed (`accountClosedMail`). Each says where to get help;
 * - a notice to an address that has an account already, when someone invites it
 *   (`alreadyMemberMail`), asks to use it (`addressInUseMail`) or signs up with it
 *   (`haveAccountMail`);
 * - a notice that a data request was answered (`dataAnswerMail`).
 *
 * Each is written in English here and sent in the language of whoever asked for it (decision 1921,
 * `mail-language.ts`): a line is looked up whole, so keep a sentence whole and in one string.
 *
 * Nothing else is ever sent, and no message carries anything from a library.
 *
 * Sent through Cloudflare Email Service with the `EMAIL` binding, from `MAIL_FROM`. The service is
 * in beta and a domain can be waiting to be onboarded, so sending never throws: the caller learns
 * whether the message was taken and decides what that means (an admin's invite is then shown as a
 * link to pass on). An address is never written to the log.
 */
import { type LanguageCode, sitePath } from "@library/i18n/languages";
import {
  RECOVERY_HOLD_DAYS,
  RECOVERY_MINUTES,
  REMOVAL_GRACE_DAYS,
  SIGN_UP_MINUTES,
} from "@library/schema";
import { inLanguage, mailDirection, mailLanguage } from "./mail-language";

export interface Mail {
  to: string;
  subject: string;
  /** Paragraphs of plain text. A line that is only a link is the message's one link. */
  lines: string[];
  /** What the link does, on its button in the HTML part: "Create your account". */
  action?: string;
}

type Message = {
  to: string;
  from: { email: string; name: string };
  subject: string;
  text: string;
  html: string;
};
type Send = (message: Message) => Promise<{ messageId: string }>;

let mailService: Send | null = null;
/** Tests take messages with a stand-in mail service; null puts the binding back. */
export function useMailService(send: Send | null) {
  mailService = send;
}

export type Sent = { sent: true } | { sent: false; reason: string };

const escaped = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const isLink = (line: string) => /^https:\/\/\S+$|^http:\/\/localhost\S*$/.test(line);

/** The system's own type: a message loads nothing, a font neither. */
const TYPE = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif";
/** A grey that is read on a light ground and on a dark one: a mail program picks the ground. */
const SMALL = "font-size:13px;line-height:1.5;color:#767676";

/**
 * The HTML part: the same words, with the link as a button that says what it does and its address
 * under it, to be read first or copied. Styles are in the elements, since mail programs drop the
 * rest, and no ground or text colour is set, so a dark one stays readable. No picture, nothing
 * loaded and no tracking: a message tells nobody it was opened.
 */
export function htmlOf(
  mail: Pick<Mail, "subject" | "lines" | "action">,
  language: LanguageCode = "en",
  noReply = NO_REPLY,
): string {
  const body = [...mail.lines, noReply]
    .map((line) => {
      if (line === noReply) return `<p style="margin:32px 0 0;${SMALL}">${escaped(line)}</p>`;
      if (!isLink(line)) return `<p style="margin:0 0 16px">${escaped(line)}</p>`;
      return [
        `<p style="margin:24px 0 8px"><a href="${escaped(line)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#2f5ae0;color:#ffffff;font-weight:600;text-decoration:none">${escaped(mail.action ?? OPEN)}</a></p>`,
        `<p style="margin:0 0 24px;${SMALL};word-break:break-all">${escaped(line)}</p>`,
      ].join("\n");
    })
    .join("\n");
  return `<!doctype html>
<html lang="${language}" dir="${mailDirection(language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escaped(mail.subject)}</title>
</head>
<body style="margin:0;padding:24px 16px;color-scheme:light dark">
<div style="max-width:34em;margin:0 auto;${TYPE};font-size:16px;line-height:1.5">
<p style="margin:0 0 24px;font-size:18px;font-weight:700">Ink &#38; Wit</p>
${body}
</div>
</body>
</html>`;
}

const OPEN = "Open the link";

/** The name mail comes from: staging says that it is staging. */
export const senderName = (environment: string) =>
  environment === "production" ? "Ink & Wit" : `Ink & Wit ${environment}`;

/**
 * The last line of every message. The sending address has no mailbox behind it, so the message
 * says so instead of letting a reply go nowhere unanswered.
 */
export const NO_REPLY =
  "This message was sent by Ink & Wit, inkandwit.app. Replies to it are not read.";

/** Sends one message. Never throws: a message that was not taken is answered with the reason. */
export async function sendMail(
  env: Pick<Env, "EMAIL" | "MAIL_FROM" | "ENVIRONMENT" | "SITE_ORIGIN">,
  mail: Mail,
): Promise<Sent> {
  const language = mailLanguage();
  const help = supportPage(env.SITE_ORIGIN);
  const [subject = mail.subject, action = OPEN, noReply = NO_REPLY, ...lines] = inLanguage(
    language,
    [
      mail.subject,
      mail.action ?? OPEN,
      NO_REPLY,
      // The site has its support page in every language too.
      ...mail.lines.map((line) =>
        line === help ? supportPage(`${env.SITE_ORIGIN}${sitePath(language)}`) : line,
      ),
    ],
  );
  const message: Message = {
    to: mail.to,
    from: { email: env.MAIL_FROM, name: senderName(env.ENVIRONMENT) },
    subject,
    text: `${[...lines, noReply].join("\n\n")}\n`,
    html: htmlOf({ subject, action, lines }, language, noReply),
  };
  try {
    await (mailService ? mailService(message) : env.EMAIL.send(message));
    return { sent: true };
  } catch (error) {
    const code =
      error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : "E_UNKNOWN";
    // The service's code says why, such as a domain that is not onboarded; never the address.
    console.error("mail not sent", mail.subject, code);
    return { sent: false, reason: code };
  }
}

/**
 * The page that says whom to ask, on the site of this environment (decision 1250). A member may
 * have made the account without an invitation (decision 1254), so no message sends anybody to
 * "the person who invited you".
 */
export const supportPage = (site: string) => `${site}/support`;

const HELP = "Get help";

const DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

/**
 * A member's name as a message may print it, or null. A member chooses their name freely, and a
 * message comes from the app's own address, so a name must not be able to read as the app
 * speaking, or to carry a link. It is printed only when it looks like a name (letters, digits,
 * spaces and a few marks, 40 characters at most, nothing a mail program would make a link of),
 * and then in quotation marks after words that say whose it is; otherwise it is left out.
 */
export function nameInMail(name: string | null): string | null {
  const plain = (name ?? "").replace(/\s+/gu, " ").trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’-]{0,39}$/u.test(plain)) return null;
  return /\.[\p{L}\p{N}]/u.test(plain) ? null : plain;
}

/** Who a message about an invitation is from, in fixed words around the member's name. */
const sender = (from: string | null) => {
  const name = nameInMail(from);
  return name
    ? `The invitation is from the member who goes by the name “${name}” there.`
    : "The invitation is from one of its members.";
};

/** An invite: who it is from, the link, and until when it works. */
export function inviteMail(to: string, link: string, expiresAt: number, from: string | null): Mail {
  return {
    to,
    subject: "Your invitation to Ink & Wit",
    lines: [
      "You are invited to Ink & Wit, a library with a Librarian: save what you read, and the Librarian compiles it into an encyclopedia with a source for every sentence, shows where your sources disagree and suggests what to read next.",
      sender(from),
      "It gets you in at once. The link is yours and works once, until " +
        `${DAY.format(expiresAt)}. Open it, choose a name and create a passkey.`,
      link,
      "If you did not expect this, do nothing: no account exists until the link is used.",
    ],
    action: "Create your account",
  };
}

/** The link that puts a new address on an account. */
export function confirmAddressMail(to: string, link: string): Mail {
  return {
    to,
    subject: "Confirm your e-mail address for Ink & Wit",
    lines: [
      "You asked to use this address for your Ink & Wit account. Open this link within 24 hours to confirm it:",
      link,
      "If you did not ask for this, do nothing: the account keeps its address.",
    ],
    action: "Confirm this address",
  };
}

/** To the address an account had, when it gets another one. */
export function addressChangedMail(to: string, site: string): Mail {
  return {
    to,
    subject: "The e-mail address of your Ink & Wit account changed",
    lines: [
      "Your Ink & Wit account now uses another e-mail address, confirmed from a link sent to it. This address is no longer used for the account.",
      "If you did not do this, sign in with your passkey and change it back in Membership, and get help here:",
      supportPage(site),
    ],
    action: HELP,
  };
}

/** To a member whose account was closed: by whom, until when it can be undone, and how. */
export function accountClosedMail(
  to: string,
  by: "admin" | "member",
  removalAt: number,
  site: string,
): Mail {
  const day = DAY.format(removalAt);
  return {
    to,
    subject: "Your Ink & Wit account is closed",
    lines:
      by === "member"
        ? [
            `You deleted your Ink & Wit account. It is closed now, and everything in it is deleted for good on ${day}, ${REMOVAL_GRACE_DAYS} days after you closed it.`,
            "To keep it, sign in with your passkey before that day and choose Keep my account.",
            "If you did not do this, get help here:",
            supportPage(site),
          ]
        : [
            `Your Ink & Wit account was closed by the person who looks after it. Everything in it is deleted for good on ${day}.`,
            "If that is a mistake, say so here before that day. Until then the account can be reopened with everything in it.",
            supportPage(site),
          ],
    action: HELP,
  };
}

/**
 * To an address that already has an account, when another account asks to use it. The one who
 * asked is answered as for any address, so asking tells nobody who is a member.
 */
export function addressInUseMail(to: string): Mail {
  return {
    to,
    subject: "Your e-mail address and Ink & Wit",
    lines: [
      "Someone asked to use this address for another Ink & Wit account. It is the address of your account, and an address belongs to one account, so nothing changed.",
      "If it was you, sign in to the account that has this address. If it was not, there is nothing you need to do.",
    ],
  };
}

/**
 * To an address that already has an account, when a member invites it. The member who invited is
 * answered as for any address, and no second account is made.
 */
export function alreadyMemberMail(to: string, from: string | null): Mail {
  return {
    to,
    subject: "An invitation to Ink & Wit, where you already are",
    lines: [
      "This address was invited to Ink & Wit. You already have an account with it, so there is nothing to do.",
      sender(from),
      "The person who invited you is not told that you are a member. Tell them yourself if you like.",
    ],
  };
}

/** The link that gets a member back into an account whose passkeys are lost (decision 813). */
export function recoveryMail(to: string, link: string): Mail {
  return {
    to,
    subject: "A way back into your Ink & Wit account",
    lines: [
      "Someone, probably you, said they lost the passkey of the Ink & Wit account with this address. " +
        `Open this link within ${RECOVERY_MINUTES} minutes to create a new passkey for it. It works once.`,
      link,
      "If you did not ask for this, do nothing: the account stays as it is, and the link stops working by itself. Do not pass it on: whoever opens it can sign in to your account.",
    ],
    action: "Create a new passkey",
  };
}

/** The link that makes an account for an address somebody typed to sign up (decision 1254). */
export function signUpMail(to: string, link: string): Mail {
  return {
    to,
    subject: "Your Ink & Wit account",
    lines: [
      "Someone, probably you, asked to make an Ink & Wit account with this address. " +
        `Open this link within ${SIGN_UP_MINUTES} minutes, choose a name and create a passkey. It works once.`,
      link,
      "If you did not ask for this, do nothing: no account exists until the link is used.",
    ],
    action: "Create your account",
  };
}

/** To an address that has an account already, when somebody types it to sign up. */
export function haveAccountMail(to: string): Mail {
  return {
    to,
    subject: "You already have an Ink & Wit account",
    lines: [
      "Someone, probably you, asked to make an Ink & Wit account with this address. It has one already, so nothing changed.",
      "Sign in the way you did before, with your passkey or with Google. If your passkey is lost, choose “Lost your passkey?” where you sign in, and a way back in is sent here.",
    ],
  };
}

/** What changed about the ways to sign in to an account, in a notice's words. */
const WAYS = {
  "passkey added": "A passkey was added to your Ink & Wit account.",
  "passkey added by link":
    "A passkey was added to your Ink & Wit account, with a link that was sent to this address or made by the person who looks after it.",
  "passkey added by recovery": `A passkey was added to your Ink & Wit account, with a link that was sent to this address because someone said its passkey was lost. Every device was signed out and every assistant disconnected. For ${RECOVERY_HOLD_DAYS} days the new passkey can remove no other way to sign in and cannot change this address, so the way you signed in before stays yours.`,
  "passkey removed":
    "A passkey was removed from your Ink & Wit account. Every other device was signed out and every assistant disconnected.",
  "google added":
    "A Google account was added as a way to sign in to your Ink & Wit account. Whoever signs in to that Google account can now open your library.",
  "google removed":
    "The Google account that signed in to your Ink & Wit account was removed. It opens nothing any more. Every other device was signed out and every assistant disconnected.",
} as const;

/**
 * To an account's address, when an assistant was connected to it (decision 1493). The assistant's
 * name is its own choice, so it is not in the message: a stranger could write one there.
 */
export function assistantConnectedMail(to: string, site: string): Mail {
  return {
    to,
    subject: "An assistant was connected to your Ink & Wit account",
    lines: [
      "An assistant can now search and read your library, and add to it if that was allowed. It was connected by someone who was signed in to your account.",
      "If this was you, there is nothing to do. If it was not, sign in and disconnect it under Extension and assistants in Membership, remove any way to sign in that you do not know, and get help here:",
      supportPage(site),
    ],
    action: HELP,
  };
}

/** To a member whose data request was answered. The answer is in the app only. */
export function dataAnswerMail(to: string): Mail {
  return {
    to,
    subject: "Your request about your data was answered",
    lines: [
      "The person who looks after Ink & Wit answered what you asked about the data kept about you.",
      "The answer is in the app, under Your data in Membership.",
    ],
  };
}

export type WayChange = keyof typeof WAYS;

/** To an account's address, whenever one of its ways to sign in is added or removed. */
export function waysChangedMail(to: string, change: WayChange, site: string): Mail {
  return {
    to,
    subject: "The ways to sign in to your Ink & Wit account changed",
    lines: [
      WAYS[change],
      "If this was you, there is nothing to do. If it was not, sign in, remove what you do not know under Ways to sign in in Membership, and get help here:",
      supportPage(site),
    ],
    action: HELP,
  };
}
