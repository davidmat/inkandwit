/** The language a member chose on this browser, and choosing another. */
import { type LanguageCode, languageOf } from "./languages.ts";

/** Where the choice is kept; without one, the page takes the browser's own language. */
export const LANGUAGE_KEY = "library-language";

export function chosenLanguage(): LanguageCode | null {
  try {
    const chosen = localStorage.getItem(LANGUAGE_KEY);
    return chosen === "en" || chosen === "xx" || (chosen && languageOf(chosen))
      ? (chosen as LanguageCode)
      : null;
  } catch {
    return null;
  }
}

/** Takes another language, or the browser's own; the page is read again in it. */
export function chooseLanguage(code: LanguageCode | null) {
  try {
    if (code) localStorage.setItem(LANGUAGE_KEY, code);
    else localStorage.removeItem(LANGUAGE_KEY);
  } catch {
    // Storage can be off (private windows): the page then stays in the browser's language.
  }
  location.reload();
}
