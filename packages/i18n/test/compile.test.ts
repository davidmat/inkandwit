import { describe, expect, it } from "vitest";
import { compile } from "../src/compile.ts";

const said = (source: string, apart = {}) =>
  compile(source, "/apps/web/src/Page.tsx", "words", new Set(["Sapere aude"]), apart)?.messages.map(
    ({ text }) => text,
  ) ?? [];

describe("the English an app shows (decision 1915)", () => {
  it("takes the text of an element as one message, with its values and elements named in it", () => {
    expect(said("const a = <p>Saved by <b>{name}</b> on {day}.</p>;")).toEqual([
      "Saved by <1/> on {day}.",
    ]);
  });

  it("hands over a choice inside a sentence as whole sentences", () => {
    expect(said('const a = <p>{n} item{n === 1 ? "" : "s"} left</p>;').sort()).toEqual([
      "{n} item left",
      "{n} items left",
    ]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is source.
    expect(said('const a = `Moved ${n} ${n === 1 ? "page" : "pages"}`;').sort()).toEqual([
      "Moved {n} page",
      "Moved {n} pages",
    ]);
  });

  it("takes what is spoken in an attribute, and words in a list", () => {
    expect(
      said('const a = <input aria-label="find" placeholder="Name" className="Big one" />;'),
    ).toEqual(["find", "Name"]);
    expect(said('const a = [x ? "rests on unread sources" : null].filter(Boolean);')).toEqual([
      "rests on unread sources",
    ]);
  });

  it("leaves what is for the program", () => {
    expect(said('const a = kind === "Saved pages"; localStorage.getItem("My key");')).toEqual([]);
    expect(said('const a = { className: "row wide-row", href: "/items" };')).toEqual([]);
    expect(said("const a = <p>Sapere aude</p>;")).toEqual([]);
    expect(said("const a = <code>Not words</code>;")).toEqual([]);
  });

  it("keeps apart a word that means another thing in another place", () => {
    const apart = { Archive: { "a button": "action" }, More: { "/Page.tsx": "level" } };
    expect(said("const a = <><h1>Archive</h1><button>Archive</button></>;", apart)).toEqual([
      "Archive",
      "Archive@action",
    ]);
    expect(said('const LEVELS = ["Less", "More"];', apart)).toEqual(["Less", "More@level"]);
  });
});
