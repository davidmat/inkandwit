import { describe, expect, it } from "vitest";
import { faultOf, readCatalogue } from "../src/catalogue.ts";
import { LANGUAGES } from "../src/languages.ts";
import { logicalStyles } from "../src/logical.ts";

describe("the translations", () => {
  // What a language lacks is shown in English and fails nothing: a new sentence waits for nobody.
  it.each(LANGUAGES.map(({ code }) => code))("keep every value, element and form: %s", (code) => {
    const words = Object.entries(readCatalogue(code));
    expect(words.length).toBeGreaterThan(1000);
    expect(
      words.flatMap(([text, translated]) => {
        const fault = faultOf(text, translated, code);
        return fault ? [`${text}: ${fault}`] : [];
      }),
    ).toEqual([]);
  });

  it("are refused when they lose something", () => {
    expect(faultOf("{n} items", "položky", "cs")).toBe("loses {n}");
    expect(faultOf("{n} items", "{n, plural, one {#} other {#}}", "pl")).toMatch(/has no form/);
    expect(faultOf("Open <1>it</1>", "Otevřít", "cs")).toBe("loses <1>");
    expect(faultOf("Open Ink & Wit", "Otevřít Inkoust", "cs")).toMatch(/Ink & Wit/);
  });
});

describe("the stylesheet for both directions (decision 1917)", () => {
  const turned = (prop: string, value: string, file = "/src/a.css", beside: object[] = []) => {
    const added: object[] = [];
    const declaration = {
      type: "decl",
      prop,
      value,
      parent: { nodes: beside },
      source: { input: { file } },
      cloneAfter(change: object) {
        added.push(change);
        return declaration;
      },
    };
    // biome-ignore lint/suspicious/noExplicitAny: a declaration with what the step reads of one.
    logicalStyles.Once({ walkDecls: (each) => each(declaration as any) });
    return [`${declaration.prop}: ${declaration.value}`, ...added];
  };
  it("turns a side into a start or an end", () => {
    expect(turned("margin-left", "4px")).toEqual(["margin-inline-start: 4px"]);
    expect(turned("text-align", "right")).toEqual(["text-align: end"]);
    expect(turned("padding", "1px 2px 3px 4px")).toEqual([
      "padding: 1px 2px 3px 4px",
      { prop: "padding-inline", value: "4px 2px" },
    ]);
  });
  it("leaves what is centred, and the files that mean a side", () => {
    const centred = [{ prop: "transform", value: "translateX(-50%)" }];
    expect(turned("left", "50%", "/src/a.css", centred)).toEqual(["left: 50%"]);
    expect(turned("left", "0", "/src/membership-card.css")).toEqual(["left: 0"]);
  });
});
