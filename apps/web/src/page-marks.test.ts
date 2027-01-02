import { describe, expect, it } from "vitest";
import { markedRuns, markSentences, titleLinks } from "./page-marks";

describe("the sentences a revision added", () => {
  it("are marked where they stand, across a citation", () => {
    const body = markSentences("Old one. [item:a]\n\n- New one [item:b] goes on.", [
      "New one [item:b] goes on.",
    ]);
    const runs = markedRuns();
    const read = ["Old one. ", ...body.split("\n\n- ").slice(1)].flatMap((line) =>
      line.split(/\[item:b\]/).flatMap(runs),
    );
    expect(read).toEqual([
      { words: "Old one. ", marked: false },
      { words: "New one ", marked: true },
      { words: " goes on.", marked: true },
    ]);
    expect(runs("After it.")).toEqual([{ words: "After it.", marked: false }]);
  });

  it("do not disturb one another, and words with a $ stay as they are", () => {
    const runs = markedRuns();
    expect(runs(markSentences("It costs $& more. It costs $1.", ["It costs $& more."]))).toEqual([
      { words: "It costs $& more.", marked: true },
      { words: " It costs $1.", marked: false },
    ]);
  });

  const marked = (body: string, sentences: string[]) =>
    markSentences(body, sentences).replaceAll("\uE000", "<").replaceAll("\uE001", ">");

  it("are not marked inside a longer sentence, a heading or a figure's line", () => {
    expect(
      marked("So they say it does. It does. [item:a]", ["it does.", "It does. [item:a]"]),
    ).toBe("So they say it does. <It does. [item:a]>");
    const body = "## Trees give shade\n\n[figure:h1]\n\n- Trees give shade\n> Trees give shade";
    expect(marked(body, ["Trees give shade", "[figure:h1]"])).toBe(
      "## Trees give shade\n\n[figure:h1]\n\n- <Trees give shade>\n> <Trees give shade>",
    );
  });

  it("are marked with their bold words, and each time they were added", () => {
    expect(marked("**Raft** is simple. Old. **Raft** is simple.", ["**Raft** is simple."])).toBe(
      "<**Raft** is simple.> Old. <**Raft** is simple.>",
    );
  });
});

describe("the titles a text names", () => {
  const pages = [
    { id: "p1", title: "Raft" },
    { id: "p2", title: "Raft and Paxos" },
    { id: "p3", title: "C++" },
  ];
  it("link once each, the longer of two that begin alike", () => {
    const read = titleLinks(pages);
    expect(read("Raft and Paxos agree; Raft is simpler. Raft again.")).toEqual([
      { id: "p2", title: "Raft and Paxos" },
      " agree; ",
      { id: "p1", title: "Raft" },
      " is simpler. Raft again.",
    ]);
    expect(read("Raft, in the next paragraph.")).toEqual(["Raft, in the next paragraph."]);
  });

  it("link only as whole words, in the title's own letters", () => {
    const read = titleLinks(pages);
    expect(read("Rafting, a raft and Rafté.")).toEqual(["Rafting, a raft and Rafté."]);
    expect(read("Written in C++.")).toEqual(["Written in ", { id: "p3", title: "C++" }, "."]);
  });
});
