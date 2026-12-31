import { describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { describe as said, saveAll, sharedText } from "./capture";
import { WAITING } from "./outbox";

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

describe("a save into a Collection that the Collection refuses", () => {
  it("is a save, and says only that it was not added to the Collection", async () => {
    const api = {
      save: vi.fn(async () => ({ id: "i1", type: "article" as const, status: "queued" as const })),
      addToCollection: vi.fn(async () => {
        throw new Error("gone");
      }),
    } as unknown as Api;
    const outcome = await saveAll(api, ["https://example.com/a"], [], "c1");
    expect(outcome.saved).toEqual(["i1"]);
    expect(outcome.failed).toEqual([]);
    expect(said(outcome)).toBe(
      "Saved 1 item. Saved, but not added to the Collection: https://example.com/a (gone).",
    );
  });
});

describe("a choice of shelf for a save kept offline", () => {
  it("is said to be not filed yet, since the outbox saves the link as the API files it", async () => {
    const link = "https://example.com/essay";
    const api = {
      save: vi.fn(async () => ({ id: `${WAITING}1`, status: "queued" as const })),
      moveToShelf: vi.fn(),
    } as unknown as Api;
    const outcome = await saveAll(
      api,
      [link],
      [],
      undefined,
      new Map([[link, { what: "reference", own: true }]]),
    );
    expect(api.moveToShelf).not.toHaveBeenCalled();
    expect(said(outcome)).toContain(
      `Not filed as you chose: ${link} (it waits to be saved; move it once it is in).`,
    );
  });
});

describe("a link already kept, saved again", () => {
  const link = "https://github.com/a/b";
  const saving = (shelf: "reading" | "stacks") =>
    ({
      save: vi.fn(async () => ({
        id: "i1",
        type: "repo" as const,
        status: "ready" as const,
        shelf,
      })),
      moveToShelf: vi.fn(async () => ({})),
    }) as unknown as Api;

  it("is moved by the shelf it is on, not the one its kind is filed on", async () => {
    const api = saving("reading");
    const outcome = await saveAll(
      api,
      [link],
      [],
      undefined,
      new Map([[link, { what: "reference", own: true }]]),
    );
    expect(api.moveToShelf).toHaveBeenCalledWith("i1", "reference");
    expect(outcome.reference).toBe(1);
  });

  it("stays in the Archive, and is not said to be in Reference", async () => {
    const api = saving("stacks");
    const outcome = await saveAll(
      api,
      [link],
      [],
      undefined,
      new Map([[link, { what: "reference", own: true }]]),
    );
    expect(api.moveToShelf).not.toHaveBeenCalled();
    expect(outcome.reference).toBe(0);
  });

  it("is never moved by what Add offered, only by what the owner picked", async () => {
    const api = saving("reading");
    const outcome = await saveAll(
      api,
      [link],
      [],
      undefined,
      new Map([[link, { what: "reference" }]]),
    );
    expect(api.moveToShelf).not.toHaveBeenCalled();
    expect(outcome.reference).toBe(0);
  });
});
