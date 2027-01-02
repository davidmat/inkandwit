/**
 * The language of an e-mail (decision 1921): the one of whoever asked for it, as their browser or
 * the web app names it in `Accept-Language`. It is known while their request is answered and what
 * it set going runs, and kept nowhere, so a message that nobody's request sends (an admin's, an
 * assistant's) is in English. An invitation is in the language of the member who sends it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { type LanguageCode, languageFor, languageOf } from "@library/i18n/languages";
import { heard, speak, type Words } from "@library/i18n/say";
import type { MiddlewareHandler } from "hono";
import { MAIL_WORDS } from "./mail-words.gen";

const asked = new AsyncLocalStorage<LanguageCode>();

/** The languages a browser asks for, in its order. */
export const languageAsked = (header: string | undefined): LanguageCode =>
  languageFor(
    (header ?? "")
      .split(",")
      .map((part) => {
        const [tag = "", ...rest] = part.trim().split(";");
        const q = /q=([\d.]+)/.exec(rest.join(";"))?.[1];
        return { tag: tag.trim(), q: q === undefined ? 1 : Number(q) };
      })
      .filter(({ tag, q }) => tag && tag !== "*" && q > 0)
      .sort((a, b) => b.q - a.q)
      .map(({ tag }) => tag),
  );

/** Keeps the language of a request for the messages it sends. */
export const knowLanguage: MiddlewareHandler = (c, next) =>
  asked.run(languageAsked(c.req.header("Accept-Language")), next);

/** The language of a message sent now. */
export const mailLanguage = (): LanguageCode => asked.getStore() ?? "en";

export const mailDirection = (code: LanguageCode) => (languageOf(code)?.rtl ? "rtl" : "ltr");

/**
 * Lines of a message in a language: each is looked up whole, as an English sentence. A line with no
 * translation stays in English. Nothing waits in here, so two messages never share a language.
 */
export function inLanguage(code: LanguageCode, lines: readonly string[]): string[] {
  const words = MAIL_WORDS[code];
  if (!words) return [...lines];
  speak(code, JSON.parse(words) as Words);
  try {
    return lines.map((line) => heard(line));
  } finally {
    speak("en", {});
  }
}
