/**
 * The language of the app on this browser (decision 1916): the browser's own where Ink & Wit speaks
 * it, or the one chosen here. Another language reads the page again, since the app's words are
 * chosen once, before it starts.
 */
import { LANGUAGES, type LanguageCode, languageFor, languageOf } from "@library/i18n";
import { chooseLanguage, chosenLanguage } from "@library/i18n/start";

export function LanguageSetting({ choose = chooseLanguage }: { choose?: typeof chooseLanguage }) {
  const own = languageFor(navigator.languages ?? [navigator.language]);
  const ownName = languageOf(own)?.name ?? "English";
  return (
    <div className="field">
      <label htmlFor="language">Language</label>
      <select
        id="language"
        value={chosenLanguage() ?? ""}
        onChange={(event) => choose((event.target.value || null) as LanguageCode | null)}
      >
        <option value="">Match browser ({ownName})</option>
        <option value="en" lang="en">
          English
        </option>
        {LANGUAGES.map(({ code, name }) => (
          <option key={code} value={code} lang={code}>
            {name}
          </option>
        ))}
      </select>
      <p>
        <small>
          For the app's own words. What you save stays in its language, and the Librarian writes in
          English. Saved on this browser.
        </small>
      </p>
    </div>
  );
}
