/**
 * Account e-mail (decision 766; `src/mail.ts`): what a message looks like, and that sending never
 * throws and never writes an address to the log.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accountClosedMail,
  addressChangedMail,
  addressInUseMail,
  alreadyMemberMail,
  confirmAddressMail,
  dataAnswerMail,
  htmlOf,
  inviteMail,
  NO_REPLY,
  nameInMail,
  senderName,
  sendMail,
} from "../src/mail";
import { testEnv } from "./helpers";
import { mailTo, refuseMail } from "./mail";

afterEach(() => {
  refuseMail(null);
  vi.restoreAllMocks();
});

describe("a message", () => {
  it("has the same words as text and as HTML, with a link where a line is one", () => {
    const html = htmlOf([
      "Ada & <Grace> invite you.",
      "https://members.example/register#invite=abc",
    ]);
    expect(html).toContain("<p>Ada &#38; &#60;Grace&#62; invite you.</p>");
    expect(html).toContain(
      '<p><a href="https://members.example/register#invite=abc">https://members.example/register#invite=abc</a></p>',
    );
    // No picture and nothing that reports the message was opened.
    expect(html).not.toMatch(/<img|<script|<link/);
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
    expect(message?.html).toContain(`<p>${NO_REPLY.replace("&", "&#38;")}</p>`);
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
    expect(addressChangedMail("a@example.test").lines.join(" ")).toContain(
      "another e-mail address",
    );
    expect(accountClosedMail("a@example.test", "member", day).lines.join(" ")).toContain(
      "Keep my account",
    );
    expect(accountClosedMail("a@example.test", "admin", day).lines.join(" ")).toContain(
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
