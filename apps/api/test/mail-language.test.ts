/** E-mails in the language of whoever asked for them (decision 1921). */

import { env, SELF } from "cloudflare:test";
import { LANGUAGES } from "@library/i18n/languages";
import { describe, expect, it } from "vitest";
import {
  accountClosedMail,
  addressChangedMail,
  addressInUseMail,
  alreadyMemberMail,
  assistantConnectedMail,
  confirmAddressMail,
  dataAnswerMail,
  haveAccountMail,
  inviteMail,
  type Mail,
  recoveryMail,
  signUpMail,
  type WayChange,
  waysChangedMail,
} from "../src/mail";
import { inLanguage, knowLanguage, languageAsked } from "../src/mail-language";
import { mailTo } from "./mail";

const LINK = "https://members.example.test/register#invite=abc";
const SITE = "https://example.test";
const DAY = Date.UTC(2027, 2, 12);
const WAYS: WayChange[] = [
  "passkey added",
  "passkey added by link",
  "passkey added by recovery",
  "passkey removed",
  "google added",
  "google removed",
];
const ALL: Mail[] = [
  inviteMail("a@b.test", LINK, DAY, "Ada"),
  inviteMail("a@b.test", LINK, DAY, null),
  confirmAddressMail("a@b.test", LINK),
  addressChangedMail("a@b.test", SITE),
  accountClosedMail("a@b.test", "admin", DAY, SITE),
  accountClosedMail("a@b.test", "member", DAY, SITE),
  addressInUseMail("a@b.test"),
  alreadyMemberMail("a@b.test", "Ada"),
  recoveryMail("a@b.test", LINK),
  signUpMail("a@b.test", LINK),
  haveAccountMail("a@b.test"),
  assistantConnectedMail("a@b.test", SITE),
  dataAnswerMail("a@b.test"),
  ...WAYS.map((change) => waysChangedMail("a@b.test", change, SITE)),
];

describe("the language of an e-mail", () => {
  it("is what the browser asks for first", () => {
    expect(languageAsked("nl-BE,nl;q=0.9,en;q=0.8")).toBe("nl");
    expect(languageAsked("en;q=0.5, pt;q=0.9")).toBe("pt-BR");
    expect(languageAsked("zh-TW")).toBe("zh-Hant");
    expect(languageAsked("*")).toBe("en");
    expect(languageAsked(undefined)).toBe("en");
  });

  it.each(LANGUAGES.map(({ code }) => code))(
    "finds every sentence of every message: %s",
    (code) => {
      for (const { subject, action, lines } of ALL) {
        const english = [subject, ...(action ? [action] : []), ...lines];
        const said = inLanguage(code, english);
        english.forEach((line, i) => {
          // A link is nobody's sentence and comes through letter for letter.
          if (line.startsWith("https://")) expect(said[i]).toBe(line);
          else expect(said[i], line).not.toBe(line);
        });
        // A date is written out in the language, and no value is left unfilled.
        expect(said.join(" ")).not.toMatch(/12 March 2027|[{}]/);
      }
      expect(inLanguage(code, ["Nobody translated this."])).toEqual(["Nobody translated this."]);
    },
  );

  it("is that of the request it answers, and English where there is none", async () => {
    const { sendMail } = await import("../src/mail");
    const send = (to: string) =>
      sendMail(env as unknown as Env, addressChangedMail(to, env.SITE_ORIGIN));
    const from = (language: string) =>
      ({ req: { header: () => language } }) as unknown as Parameters<typeof knowLanguage>[0];
    await Promise.all([
      knowLanguage(from("de"), async () => void (await send("de@lang.test"))),
      knowLanguage(from("he"), async () => void (await send("he@lang.test"))),
      send("en@lang.test"),
    ]);
    const [german, hebrew, english] = ["de", "he", "en"].map((code) => mailTo(`${code}@lang.test`));
    expect(german?.html).toContain('<html lang="de" dir="ltr">');
    expect(german?.text).toContain(`${env.SITE_ORIGIN}/de/support\n`);
    expect(hebrew?.html).toContain('<html lang="he" dir="rtl">');
    expect(english?.subject).toBe("The e-mail address of your Ink & Wit account changed");
    expect(english?.text).toContain(`${env.SITE_ORIGIN}/support\n`);
    expect(new Set([german, hebrew, english].map((mail) => mail?.subject)).size).toBe(3);
  });

  it("reaches the answer to the request slip, a page in the language of its form", async () => {
    const send = (fields: Record<string, string>) =>
      SELF.fetch("https://api.test/invite-requests", {
        method: "POST",
        redirect: "manual",
        headers: {
          Origin: env.SITE_ORIGIN,
          "Content-Type": "application/x-www-form-urlencoded",
          "CF-Connecting-IP": "203.0.113.77",
        },
        body: new URLSearchParams(fields).toString(),
      });
    const page = async (language: string) =>
      (await send({ email: "no address", language })).headers.get("Location");
    expect(await page("de")).toBe(`${env.SITE_ORIGIN}/de/request-again`);
    expect(await page("en")).toBe(`${env.SITE_ORIGIN}/request-again`);
    expect(await page("//elsewhere.test")).toBe(`${env.SITE_ORIGIN}/request-again`);
  });
});
