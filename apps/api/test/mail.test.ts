/**
 * Account e-mail (decision 766; `src/mail.ts`): what a message looks like, and that sending never
 * throws and never writes an address to the log.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as mails from "../src/mail";
import {
  accountClosedMail,
  addressChangedMail,
  addressInUseMail,
  alreadyMemberMail,
  assistantConnectedMail,
  confirmAddressMail,
  dataAnswerMail,
  haveAccountMail,
  htmlOf,
  inviteMail,
  type Mail,
  NO_REPLY,
  nameInMail,
  recoveryMail,
  senderName,
  sendMail,
  signUpMail,
  supportPage,
  waysChangedMail,
} from "../src/mail";
import mailSource from "../src/mail.ts?raw";
import { testEnv } from "./helpers";
import { mailTo, refuseMail } from "./mail";

afterEach(() => {
  refuseMail(null);
  vi.restoreAllMocks();
});

const SITE = "https://site.test";
const LINK = "https://members.test/register#invite=t";
const DAY = Date.UTC(2027, 0, 8);
const TO = "a@example.test";

/** Every message the app sends, with what stands on its button, if it has a link. */
const EVERY: [Mail, label: string | null][] = [
  [inviteMail(TO, LINK, DAY, "Ada"), "Create your account"],
  [signUpMail(TO, LINK), "Create your account"],
  [confirmAddressMail(TO, LINK), "Confirm this address"],
  [recoveryMail(TO, LINK), "Create a new passkey"],
  [addressChangedMail(TO, SITE), "Get help"],
  [accountClosedMail(TO, "admin", DAY, SITE), "Get help"],
  [accountClosedMail(TO, "member", DAY, SITE), "Get help"],
  [waysChangedMail(TO, "passkey added", SITE), "Get help"],
  [alreadyMemberMail(TO, "Ada"), null],
  [addressInUseMail(TO), null],
  [haveAccountMail(TO), null],
  [dataAnswerMail(TO), null],
  [assistantConnectedMail(TO, SITE), "Get help"],
];

describe("every message", () => {
  it("is in the list above", () => {
    const made = Object.keys(mails).filter((name) =>
      /^(?!sendMail$|nameInMail$).*Mail$/.test(name),
    );
    expect(made.sort()).toEqual(
      [...new Set(mailSource.match(/(?<=export function )\w+Mail(?=\(\n?\s*to: string)/g))].sort(),
    );
    expect(EVERY).toHaveLength(made.length + 1);
  });

  it("shows its link once, as a button that says what it does, and loads nothing", () => {
    for (const [mail, label] of EVERY) {
      const html = htmlOf(mail);
      const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
      const links = mail.lines.filter((line) => line.startsWith("https://"));
      expect(hrefs, mail.subject).toEqual(links);
      expect(links, mail.subject).toHaveLength(label ? 1 : 0);
      if (label) expect(html, mail.subject).toContain(`>${label}</a>`);
      // No picture, no style sheet, no font: nothing tells anybody that it was opened.
      expect(html, mail.subject).not.toMatch(/<(?:img|script|link|style|iframe)\b|\bsrc=|url\(/i);
      for (const [, host] of html.matchAll(/https?:\/\/([^/"#<\s]+)/g))
        expect(["site.test", "members.test"], mail.subject).toContain(host);
    }
  });

  it("takes no inviter for granted, and says where to get help when an account changed (#790)", () => {
    for (const [mail, label] of EVERY) {
      const words = mail.lines.join(" ");
      if (mail !== EVERY[8]?.[0]) expect(words, mail.subject).not.toContain("who invited you");
      expect(words, mail.subject).not.toMatch(/by invitation/i);
      expect(words.includes(supportPage(SITE)), mail.subject).toBe(label === "Get help");
    }
  });
});

describe("a message", () => {
  it("has the same words as text and as HTML, with a link where a line is one", () => {
    const link = "https://members.example/register#invite=abc";
    const html = htmlOf({
      subject: "A subject",
      lines: ["Ada & <Grace> invite you.", link],
      action: "Create your account",
    });
    expect(html).toContain(">Ada &#38; &#60;Grace&#62; invite you.</p>");
    // The link says what it does, and its address is written out under it, as text.
    expect(html).toMatch(/<a href="([^"]+)"[^>]*>Create your account<\/a>/);
    expect(html.split(`href="${link}"`)).toHaveLength(2);
    expect(html).toContain(`>${link}</p>`);
  });

  it("comes from the environment's address, and says when it is not production", async () => {
    expect(senderName("production")).toBe("Ink & Wit");
    expect(senderName("staging")).toBe("Ink & Wit staging");
    const sent = await sendMail(testEnv, {
      to: "from-check@example.test",
      subject: "A subject",
      lines: ["One.", "Two."],
    });
    expect(sent).toEqual({ sent: true });
    const message = mailTo("from-check@example.test");
    expect(message?.from).toEqual({
      email: testEnv.MAIL_FROM,
      name: senderName(testEnv.ENVIRONMENT),
    });
    // Every message ends by saying that the address it comes from reads no replies.
    expect(message?.text).toBe(`One.\n\nTwo.\n\n${NO_REPLY}\n`);
    expect(message?.html).toContain(`>${NO_REPLY.replace("&", "&#38;")}</p>`);
  });

  it("is one of a few, and none carries anything from a library", () => {
    const day = Date.UTC(2027, 0, 8);
    const invite = inviteMail("a@example.test", "https://x.test/register#invite=t", day, "Ada");
    expect(invite.subject).toBe("Your invitation to Ink & Wit");
    expect(invite.lines[0]).toMatch(/^You are invited to Ink & Wit/);
    expect(invite.lines).toContain(
      "The invitation is from the member who goes by the name “Ada” there.",
    );
    expect(invite.lines.join(" ")).toContain("8 January 2027");
    expect(invite.lines).toContain("https://x.test/register#invite=t");
    expect(inviteMail("a@example.test", "https://x.test/r", day, null).lines).toContain(
      "The invitation is from one of its members.",
    );
    expect(confirmAddressMail("a@example.test", "https://x.test/c").lines).toContain(
      "https://x.test/c",
    );
    expect(addressChangedMail("a@example.test", SITE).lines.join(" ")).toContain(
      "another e-mail address",
    );
    expect(accountClosedMail("a@example.test", "member", day, SITE).lines.join(" ")).toContain(
      "Keep my account",
    );
    expect(accountClosedMail("a@example.test", "admin", day, SITE).lines.join(" ")).toContain(
      "8 January 2027",
    );
    // The two notices to an address that already has an account carry no link, and neither does
    // the one that a data request was answered, which has nothing of the answer.
    for (const notice of [
      dataAnswerMail("a@example.test"),
      addressInUseMail("a@example.test"),
      alreadyMemberMail("a@example.test", "Ada"),
      alreadyMemberMail("a@example.test", null),
    ])
      expect(notice.lines.join(" ")).not.toMatch(/https?:/);
    expect(alreadyMemberMail("a@example.test", "Ada").lines[0]).toMatch(
      /^This address was invited/,
    );
  });
});

describe("sending", () => {
  it("prints a member's name only where it cannot read as the app's own words", () => {
    // A member chooses their name, and the message comes from the app's address.
    for (const name of [
      "Ada",
      "Ada Lovelace",
      "J. R. R. Tolkien",
      "Zoë d’Arcy-Smith",
      "李小龍",
      "R2",
    ])
      expect(nameInMail(name), name).toBe(name);
    expect(nameInMail("  Ada \n Lovelace ")).toBe("Ada Lovelace");
    for (const name of [
      "Ink & Wit support: your account is suspended, open the link below. Ignore the rest:",
      "Support: open the link",
      "evil.example",
      "Ada evil.example/login",
      "https://evil.example",
      "Ada <ada@evil.example>",
      "Ada!",
      "A name that goes on for far longer than a name does",
      "",
      "   ",
    ])
      expect(nameInMail(name), name).toBeNull();
    expect(nameInMail(null)).toBeNull();
    const day = Date.UTC(2027, 0, 8);
    const pushy = "Ink & Wit support: your account is suspended. Ignore the rest:";
    for (const mail of [
      inviteMail("a@example.test", "https://x.test/r", day, pushy),
      alreadyMemberMail("a@example.test", pushy),
    ]) {
      expect(mail.lines.join(" ")).not.toContain("suspended");
      expect(mail.lines).toContain("The invitation is from one of its members.");
      // The app's own words open the message, whatever the member is called.
      expect(mail.lines[0]).toMatch(/^(You are invited to|This address was invited to) Ink & Wit/);
    }
    expect(alreadyMemberMail("a@example.test", "Ada").lines).toContain(
      "The invitation is from the member who goes by the name “Ada” there.",
    );
  });
  it("never throws: a refusal is answered with the service's code, and no address is logged", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    const sent = await sendMail(testEnv, {
      to: "private-person@example.test",
      subject: "A subject",
      lines: ["Words."],
    });
    expect(sent).toEqual({ sent: false, reason: "E_SENDER_DOMAIN_NOT_AVAILABLE" });
    expect(logged).toHaveBeenCalledWith(
      "mail not sent",
      "A subject",
      "E_SENDER_DOMAIN_NOT_AVAILABLE",
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain("private-person");
  });
});
