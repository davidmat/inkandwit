import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { asTyped } from "./address";
import { routeTree } from "./routeTree.gen";
import { askHref } from "./Search";

/** What a page is handed from an address, by the app's own routes. */
async function land(path: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return router.state.location;
}

/** Words the router reads as something else when they stand in an address as they are. */
const READ_AS_SOMETHING_ELSE = [
  '"exact phrase"',
  "1e3",
  "1.0",
  "2026",
  "-0",
  "true",
  "false",
  "null",
  '{"a": 1}',
  "[1, 2]",
  '"a" or "b"',
];

describe("words in an address arrive as they were typed", () => {
  it("leaves alone words the router reads as themselves", () => {
    for (const words of ["errors & values?", "agent undo", "007", "1,000", "it's", "x=1"]) {
      expect(asTyped(words)).toBe(words);
    }
    // The link is what it always was for such words.
    expect(askHref(" errors & values? ")).toBe("/chat?ask=errors%20%26%20values%3F");
  });

  it("hands Chat the words that were searched for, whatever they look like", async () => {
    for (const words of [...READ_AS_SOMETHING_ELSE, "errors & values?", "007", "søren's café"]) {
      const at = await land(askHref(words));
      expect(at.pathname).toBe("/chat");
      expect(at.search, words).toEqual({ ask: words });
    }
  });

  it("would lose them without quotes of its own: a phrase its quotes, 1e3 its spelling", async () => {
    // What the router makes of the words as they stand, which is why `asTyped` is there.
    expect((await land(`/chat?ask=${encodeURIComponent('"exact phrase"')}`)).search).toEqual({
      ask: "exact phrase",
    });
    expect((await land("/chat?ask=1e3")).search).toEqual({ ask: 1000 });
    expect((await land("/chat?ask=true")).search).toEqual({ ask: true });
  });

  it("keeps the card beside the words", async () => {
    const at = await land(`/chat?card=card-1&ask=${encodeURIComponent(asTyped("1e3"))}`);
    expect(at.search).toEqual({ card: "card-1", ask: "1e3" });
  });
});
