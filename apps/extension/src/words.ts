/**
 * The extension in the browser's language (decision 1922). The build hands its English over
 * (`packages/i18n`) and puts each language's words in `_locales`, where Chrome picks the one of the
 * browser; the whole catalogue is one message there, read once. English has none, and a page's
 * script or a test without `chrome.i18n` is in English too.
 */
import { type LanguageCode, rightToLeft, speak, spoken, type Words } from "@library/i18n/say";

export { $say, heard, spoken, translationOf } from "@library/i18n/say";

/** The name of the one message, in every `_locales` file. */
export const WORDS_MESSAGE = "words";

const given = globalThis.chrome?.i18n?.getMessage?.(WORDS_MESSAGE);
if (given) {
  const { code, words } = JSON.parse(given) as { code: LanguageCode; words: Words };
  speak(code, words);
}

/** The language and the direction of something the extension draws. */
export function inItsLanguage(element: HTMLElement): void {
  element.lang = spoken();
  element.dir = rightToLeft() ? "rtl" : "ltr";
}
