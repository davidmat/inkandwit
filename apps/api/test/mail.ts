/**
 * The mail service's stand-in for every API test (a setup file): no test sends mail. Messages the
 * API handed over are kept in `sentMail`, newest last; `mailTo` finds the latest to an address,
 * and `refuseMail` makes the service refuse, as it does while a domain is not onboarded.
 */
import { useMailService } from "../src/mail";

export interface SentMail {
  to: string;
  from: { email: string; name: string };
  subject: string;
  text: string;
  html: string;
}

export const sentMail: SentMail[] = [];
let refusal: string | null = null;

/** From now on the service refuses every message with this code; null takes messages again. */
export function refuseMail(code: string | null): void {
  refusal = code;
}

useMailService(async (message) => {
  if (refusal) throw Object.assign(new Error("refused"), { code: refusal });
  sentMail.push(message);
  return { messageId: `test-${sentMail.length}` };
});

/** The latest message to an address. */
export const mailTo = (address: string): SentMail | undefined =>
  sentMail.findLast((message) => message.to === address);

/** The token in the link of a message: `#invite=` or `#token=`. */
export function tokenIn(message: SentMail | undefined): string {
  const token = message?.text.match(/#(?:invite|token)=([A-Za-z0-9_-]+)/)?.[1];
  if (!token) throw new Error("no link in this message");
  return token;
}
