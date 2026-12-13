import { describe, expect, it } from "vitest";
import { sharedText } from "./capture";

const shared = (query: string) => sharedText(new URLSearchParams(query));

describe("what a share fills the Add dialog with", () => {
  it("takes the link in the address, else the links in the text", () => {
    expect(shared("url=https%3A%2F%2Fexample.com%2Fa&text=see+https%3A%2F%2Fexample.com%2Fb")).toBe(
      "https://example.com/a\nhttps://example.com/b",
    );
    expect(shared("title=A+post&text=Read+this%3A+https%3A%2F%2Fexample.com%2Fpost.")).toBe(
      "https://example.com/post",
    );
  });

  it("takes the title and text when there is no link, and nothing from nothing", () => {
    expect(shared("title=A+thought&text=Worth+keeping")).toBe("A thought\nWorth keeping");
    expect(shared("")).toBe("");
  });
});
