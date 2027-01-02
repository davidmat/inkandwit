import { describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import {
  linksIn,
  onlyItem,
  refusedFile,
  describe as said,
  saveAll,
  sharedText,
  typedLinks,
} from "./capture";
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

describe("the links in a text (#882)", () => {
  it("keeps a bracket of the address's own, and takes off what the sentence puts after it", () => {
    const planet = "https://en.wikipedia.org/wiki/Mercury_(planet)";
    for (const text of [planet, `I read ${planet}.`, `(see ${planet})`, `(${planet}), and more`])
      expect(linksIn(text)).toEqual([planet]);
    expect(linksIn("(see https://example.com/a)")).toEqual(["https://example.com/a"]);
    expect(linksIn("[1]: https://example.com/a]")).toEqual(["https://example.com/a"]);
    expect(linksIn("https://example.com/a?x=[1]")).toEqual(["https://example.com/a?x=[1]"]);
  });

  it("takes an address typed without its https://", () => {
    expect(typedLinks("example.com/a")).toEqual(["https://example.com/a"]);
    expect(typedLinks("www.example.com")).toEqual(["https://www.example.com"]);
    expect(typedLinks("bücher.example\nlocalfirst.fm")).toEqual([
      "https://bücher.example",
      "https://localfirst.fm",
    ]);
    expect(typedLinks("Read example.com, then (go.dev/blog/errors). https://a.example/b")).toEqual([
      "https://example.com",
      "https://go.dev/blog/errors",
      "https://a.example/b",
    ]);
    // In full and without: one link.
    expect(typedLinks("https://example.com/a example.com/a")).toEqual(["https://example.com/a"]);
  });

  it("takes no prose, file, number or e-mail address for one", () => {
    for (const text of [
      "I read it. Then I slept.",
      "It was good.Then it was not.",
      "We went there.it rained",
      "e.g. this, i.e. that",
      "Mr.Smith",
      "README.md",
      "Node.js",
      "chapter.pdf",
      "version 2.0.1",
      "3.14",
      "someone@example.com",
      "The U.S. and the E.U.",
      "A thought worth keeping",
      "...",
    ])
      expect(typedLinks(text), text).toEqual([]);
  });
});

describe("a link that is in the library already (#881)", () => {
  const api = (answer: object) =>
    ({
      save: vi.fn(async () => ({ id: "i1", type: "article", status: "ready", ...answer })),
    }) as unknown as Api;

  it("is said to be there, and where; a new one is saved, and both can be opened", async () => {
    const link = "https://example.com/a";
    const kept = await saveAll(api({ keptBefore: true, shelf: "stacks" }), [link], []);
    expect(said(kept)).toBe("Already in your library, in the Archive.");
    expect(onlyItem(kept)).toBe("/items/i1");
    const fresh = await saveAll(api({ shelf: "reading" }), [link], []);
    expect(said(fresh)).toBe("Saved 1 item.");
    expect(onlyItem(fresh)).toBe("/items/i1");
    const again = await saveAll(api({ keptBefore: true, status: "queued" }), [link], []);
    expect(said(again)).toBe("Already in your library. Its page is read again.");
  });

  it("is not sent when the check said so", async () => {
    const some = api({});
    const item = { id: "i9", title: "Kept", shelf: "done" as const };
    const outcome = await saveAll(
      some,
      ["https://example.com/a", "https://example.com/b"],
      [],
      undefined,
      new Map([["https://example.com/a", { what: "kept", item }]]),
    );
    expect(some.save).toHaveBeenCalledTimes(1);
    expect(said(outcome)).toBe("Saved 1 item.");
  });
});

describe("files that are sent (#885)", () => {
  it("are PDFs, EPUBs and texts, each up to a size of its own (decision 1885)", () => {
    const MB = 1024 * 1024;
    const of = (name: string, size: number, type = "") =>
      refusedFile(Object.defineProperty(new File(["x"], name, { type }), "size", { value: size }));
    expect([of("a.pdf", 80 * MB), of("a.pdf", 81 * MB)]).toEqual([null, "size"]);
    expect([of("a.epub", 95 * MB), of("a.epub", 96 * MB)]).toEqual([null, "size"]);
    expect([of("a.md", 10 * MB), of("a.markdown", 11 * MB)]).toEqual([null, "size"]);
    expect([
      of("A.TXT", 1),
      of("a.docx", 1),
      of("page.html", 1, "text/html"),
      of("a.constructor", 1),
    ]).toEqual([null, "kind", "kind", "kind"]);
  });

  it("are named as each goes, and one that cannot be sent is not", async () => {
    const steps: string[] = [];
    const api = {
      upload: vi.fn(async (file: File) => ({ id: file.name, type: "pdf", status: "queued" })),
    } as unknown as Api;
    const pdf = (name: string, size = 1) =>
      Object.defineProperty(new File(["x"], name, { type: "application/pdf" }), "size", {
        value: size,
      });
    const files = [pdf("a.pdf"), pdf("huge.pdf", 120 * 1024 * 1024), pdf("b.pdf")];
    const outcome = await saveAll(api, [], files, undefined, undefined, (...step) =>
      steps.push(step.join(" ")),
    );
    expect(steps).toEqual(["1 2 a.pdf", "2 2 b.pdf"]);
    expect(api.upload).toHaveBeenCalledTimes(2);
    expect(said(outcome)).toBe(
      "Saved 2 items. Too large: a PDF can be at most 80 MB, an EPUB 95 MB and a text 10 MB. Skipped huge.pdf.",
    );
  });
});
