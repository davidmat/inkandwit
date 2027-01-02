import { describe, expect, it } from "vitest";
import { appCatalogues, heardWords, localization, messageOf, readAppTexts } from "../src/apple.ts";
import { readCatalogue } from "../src/catalogue.ts";
import { LANGUAGES } from "../src/languages.ts";
import { HEARD, ROOT } from "../src/sources.ts";

const value = (said: { stringUnit: { value: string } }) => said.stringUnit.value;

describe("a text of the iPhone app", () => {
  it("is a message with the names its source gives, or another app's message", () => {
    expect(messageOf("Saved to %@.", "Saved to %@.", ["place"], new Map())).toBe(
      "Saved to {place}.",
    );
    expect(messageOf("%lld of %lld", "%lld of %lld", ["count", "count"], new Map())).toBe(
      "{count} of {count2}",
    );
    expect(
      messageOf("%lld items", "%lld items", ["count"], new Map([["\0 items", "{n} items"]])),
    ).toBe("{n} items");
    expect(messageOf("Close (lines)", "Close", [], new Map())).toBe("Close@lines");
    expect(messageOf("Archive", "Archive", [], new Map())).toBe("Archive@action");
  });

  it("puts each value where the language has it", () => {
    expect(
      value(localization("Added %@ to %@", "Added {item} to {name}", "{name}: {item} 100%")),
    ).toBe("%2$@: %1$@ 100%%");
    expect(value(localization("Saved", "Saved", "100%"))).toBe("100%");
    const app = "$" + "{applicationName}";
    const siri = localization(`Ask ${app}`, "Ask {applicationName}", "{applicationName}?");
    expect(value(siri)).toBe(`${app}?`);
  });

  it("gives a count the forms of the language", () => {
    const said = localization(
      "%@ has %lld items",
      "{name} has {n} items",
      "{name}: {n, plural, one {# článek} few {# články} many {# článku} other {# článků}}",
    );
    expect(value(said)).toBe("%1$@: %#@n@");
    expect(said.substitutions?.n).toMatchObject({ argNum: 2, formatSpecifier: "lld" });
    expect(value(said.substitutions?.n?.variations.plural.few as never)).toBe("%arg články");
  });

  it("gives a sentence of the API's one for each form", () => {
    expect(
      heardWords(
        "Split “{title}” into {parts} pages",
        "„{title}” na {parts, plural, one {# stronę} few {# strony} other {# stron}}",
      ),
    ).toEqual({
      "Split “{title}” into {parts} pages": "„{title}” na {parts} stron",
      "Split “{title}” into {parts} pages@": "parts",
      "Split “{title}” into {parts} pages@one": "„{title}” na {parts} stronę",
      "Split “{title}” into {parts} pages@few": "„{title}” na {parts} strony",
    });
  });
});

it("makes the catalogues of every language", () => {
  const texts = readAppTexts(ROOT);
  expect(texts.length).toBeGreaterThan(1000);
  const all = Object.fromEntries(LANGUAGES.map(({ code }) => [code, readCatalogue(code)]));
  const files = appCatalogues(texts, HEARD, all);
  expect([...files.keys()].sort()).toEqual([
    "InkAndWit/AppShortcuts.xcstrings",
    "InkAndWit/Heard.xcstrings",
    "InkAndWit/InfoPlist.xcstrings",
    "InkAndWit/Localizable.xcstrings",
    "InkAndWitShare/Heard.xcstrings",
    "InkAndWitShare/Localizable.xcstrings",
    "InkAndWitWidgets/Localizable.xcstrings",
  ]);
});
