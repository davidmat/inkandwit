/**
 * The language of a text as its element's `lang` takes it: "nl", or "en-GB" of a page that writes
 * "en_GB". A screen reader then speaks the text in its own voice, and the browser breaks its words
 * by its own rules. Null for what names no language: such a text keeps the page's.
 */
export function languageTag(language: string | null | undefined): string | null {
  try {
    const [tag] = Intl.getCanonicalLocales(language?.trim().replaceAll("_", "-") || []);
    return tag && !/^(und|mul|zxx)\b/.test(tag) ? tag : null;
  } catch {
    return null;
  }
}
