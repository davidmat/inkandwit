import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { $draw, $say, heard, languageFor, speak } from "../src/index.ts";

afterEach(() => speak("en", {}));

describe("a sentence in the page's language", () => {
  it("is the English one until the language has it", () => {
    speak("de", {});
    expect($say("{n} items", { n: 2 })).toBe("2 items");
    expect($say("Archive@action")).toBe("Archive");
  });

  it("takes the plural form its language has for a number", () => {
    speak("cs", {
      "{n} items":
        "{n, plural, one {# položka} few {# položky} many {# položky} other {# položek}}",
    });
    expect([1, 2, 5].map((n) => $say("{n} items", { n }))).toEqual([
      "1 položka",
      "2 položky",
      "5 položek",
    ]);
  });

  it("puts elements where the translation wants them", () => {
    speak("ja", { "Open <1>{title}</1> now": "今<1>{title}</1>を開く" });
    const drawn = $draw("Open <1>{title}</1> now", { title: "A" }, [
      (inside) => <a href="/">{inside}</a>,
    ]);
    expect(renderToStaticMarkup(<p>{drawn}</p>)).toBe('<p>今<a href="/">A</a>を開く</p>');
  });

  it("knows a sentence of the API's by its shape, and its day", () => {
    speak("nl", { "Gone for good on {day}.": "Voorgoed weg op {day}.", "Up next": "Hierna" });
    expect(heard("Gone for good on 12 March 2027.")).toBe("Voorgoed weg op 12 maart 2027.");
    expect(heard("Nobody listed this.")).toBe("Nobody listed this.");
  });

  it("never translates the title of a thing that reads like the app's words", () => {
    speak("nl", { "Up next": "Hierna", "Moved {title}": "{title} verplaatst" });
    expect($say("Moved {title}", { title: "Up next" })).toBe("Up next verplaatst");
  });
});

describe("the language of a browser (decision 1916)", () => {
  it("is the first one there is, in the browser's order", () => {
    expect(languageFor(["ca", "es-MX", "en"])).toBe("es");
    expect(languageFor(["en-GB", "de"])).toBe("en");
    expect(languageFor(["ca"])).toBe("en");
    expect(languageFor(["pt-PT"])).toBe("pt-BR");
    expect(languageFor(["no"])).toBe("nb");
    expect(languageFor(["zh-TW"])).toBe("zh-Hant");
    expect(languageFor(["zh-CN"])).toBe("zh-Hans");
  });
});
