/**
 * The languages Ink & Wit is in besides English (decision 1916): the code its words are kept under
 * (BCP 47), its own name for itself, and which way it runs.
 */
export type Language = { code: string; name: string; english: string; rtl?: true };

export const LANGUAGES = [
  { code: "ar", name: "العربية", english: "Arabic", rtl: true },
  { code: "cs", name: "Čeština", english: "Czech" },
  { code: "da", name: "Dansk", english: "Danish" },
  { code: "de", name: "Deutsch", english: "German" },
  { code: "el", name: "Ελληνικά", english: "Greek" },
  { code: "es", name: "Español", english: "Spanish" },
  { code: "fi", name: "Suomi", english: "Finnish" },
  { code: "fr", name: "Français", english: "French" },
  { code: "he", name: "עברית", english: "Hebrew", rtl: true },
  { code: "hi", name: "हिन्दी", english: "Hindi" },
  { code: "id", name: "Bahasa Indonesia", english: "Indonesian" },
  { code: "it", name: "Italiano", english: "Italian" },
  { code: "ja", name: "日本語", english: "Japanese" },
  { code: "ko", name: "한국어", english: "Korean" },
  { code: "nb", name: "Norsk bokmål", english: "Norwegian (Bokmål)" },
  { code: "nl", name: "Nederlands", english: "Dutch" },
  { code: "pl", name: "Polski", english: "Polish" },
  { code: "pt-BR", name: "Português (Brasil)", english: "Portuguese (Brazil)" },
  { code: "ru", name: "Русский", english: "Russian" },
  { code: "sv", name: "Svenska", english: "Swedish" },
  { code: "tr", name: "Türkçe", english: "Turkish" },
  { code: "uk", name: "Українська", english: "Ukrainian" },
  { code: "vi", name: "Tiếng Việt", english: "Vietnamese" },
  { code: "zh-Hans", name: "简体中文", english: "Chinese (Simplified)" },
  { code: "zh-Hant", name: "繁體中文", english: "Chinese (Traditional)" },
] as const satisfies readonly Language[];

export type LanguageCode = (typeof LANGUAGES)[number]["code"] | "en";

export const languageOf = (code: string): Language | undefined =>
  LANGUAGES.find((language) => language.code === code);

/** What a browser may call a language that is kept under another code here. */
const CALLED: Record<string, string> = { no: "nb", nn: "nb", iw: "he", in: "id", pt: "pt-BR" };

/** The language for what a browser asks for, in its order of preference; English when none fits. */
export function languageFor(asked: readonly string[]): LanguageCode {
  for (const tag of asked) {
    const [base = "", ...rest] = tag.toLowerCase().split("-");
    if (base === "en") return "en";
    if (base === "zh")
      return rest.includes("hant") ||
        (!rest.includes("hans") && rest.some((part) => ["tw", "hk", "mo"].includes(part)))
        ? "zh-Hant"
        : "zh-Hans";
    const code = CALLED[base] ?? base;
    if (languageOf(code)) return code as LanguageCode;
  }
  return "en";
}

/** Where the site has its pages in a language: `/de`, and nothing before the English ones. */
export const sitePath = (code: string): string => (languageOf(code) ? `/${code}` : "");
