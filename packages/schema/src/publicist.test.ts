import { describe, expect, it } from "vitest";
import { z } from "zod";
import { boundedRecord } from "./bounded";
import { MembershipSettings, MembershipUpdate } from "./librarian";
import {
  citationMarks,
  type DraftCitation,
  exportDraft,
  formatProblem,
  PublicistSettings,
  withoutMarks,
  xPosts,
} from "./publicist";

const citation = (over: Partial<DraftCitation>): DraftCitation => ({
  type: "highlight",
  id: "h1",
  itemId: "i1",
  title: "Backpressure, explained",
  url: "https://blog.example/backpressure",
  quote: "Bounded queues push back",
  note: null,
  owner: false,
  publishable: true,
  ...over,
});

describe("drafts", () => {
  it("reads citation marks in order, once each", () => {
    expect(citationMarks("A [highlight:h1]. B [note:n1] and [highlight:h1] [item:i-2].")).toEqual([
      { type: "highlight", id: "h1" },
      { type: "note", id: "n1" },
      { type: "item", id: "i-2" },
    ]);
  });

  it("checks each format's limits without counting marks", () => {
    const post = `${"x".repeat(270)} [highlight:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee]`;
    expect(formatProblem("x", post)).toBeNull();
    expect(formatProblem("x", "y".repeat(281))).toMatch(/post 1 is longer than 280/);
    expect(formatProblem("x", Array.from({ length: 13 }, () => "post").join("\n---\n"))).toMatch(
      /at most 12 posts/,
    );
    expect(formatProblem("linkedin", "z".repeat(3001))).toMatch(/at most 3000/);
    expect(formatProblem("article", "  ")).toMatch(/empty/);
  });

  it("copies posts out without marks, and articles with numbered sources", () => {
    expect(
      exportDraft({
        format: "x",
        title: "t",
        body: "Bound your queues [highlight:h1].\n---\nYour take: I learned it twice [note:n1].",
        citations: [],
      }),
    ).toBe("Bound your queues.\n\nYour take: I learned it twice.");
    expect(xPosts("one\n---\ntwo\n ---\nthree")).toEqual(["one", "two", "three"]);
    expect(withoutMarks("A [item:i1] , b")).toBe("A, b");
    expect(
      exportDraft({
        format: "article",
        title: "Backpressure",
        body: "## Why\n- Queues push back [highlight:h1]\n  - nested [highlight:h2]\n- My view [note:n1]",
        citations: [
          citation({}),
          citation({ id: "h2" }),
          citation({ type: "note", id: "n1", owner: true }),
        ],
      }),
    ).toBe(
      "# Backpressure\n\n## Why\n- Queues push back [1]\n  - nested [1]\n- My view\n\nSources\n[1] Backpressure, explained: https://blog.example/backpressure",
    );
  });

  it("gives the Publicist's Membership section its defaults", () => {
    expect(PublicistSettings.parse({})).toEqual({
      formats: ["x", "linkedin", "article"],
      pitchesPerWeek: 3,
      notes: "",
    });
  });

  it("fills in nothing in a change to Membership: what is absent is not changed (decision 825)", () => {
    // A default in a change would be read as a change, and put every other setting back.
    expect(MembershipUpdate.parse({ settings: { recall: false } })).toEqual({
      settings: { recall: false },
    });
    expect(
      MembershipUpdate.parse({ settings: { publicist: { notes: "For engineers." } } }),
    ).toEqual({ settings: { publicist: { notes: "For engineers." } } });
    expect(MembershipUpdate.parse({ settings: {} })).toEqual({ settings: {} });
    expect(MembershipUpdate.parse({ notes: "Short answers." })).toEqual({
      notes: "Short answers.",
    });
    // What is sent is still checked as the setting is.
    expect(MembershipUpdate.safeParse({ settings: { boldness: "reckless" } }).success).toBe(false);
    expect(
      MembershipUpdate.safeParse({ settings: { publicist: { pitchesPerWeek: 11 } } }).success,
    ).toBe(false);
    expect(MembershipUpdate.safeParse({ settings: { publicist: { formats: [] } } }).success).toBe(
      false,
    );
    expect(MembershipUpdate.safeParse({}).success).toBe(false);
    // The settings themselves keep their defaults, for a member who has set nothing.
    expect(MembershipSettings.parse({})).toEqual({
      interests: [],
      exclusions: [],
      boldness: "balanced",
      bulletinFrequency: "daily",
      recall: true,
      pushNotifications: false,
      connectors: {},
      publicist: { formats: ["x", "linkedin", "article"], pitchesPerWeek: 3, notes: "" },
    });
  });
});

describe("hostile input (#252)", () => {
  it("tidies a body with a very long run of spaces in linear time", () => {
    const start = performance.now();
    expect(withoutMarks(`a${" ".repeat(100_000)}b`)).toBe("a b");
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("bounds a client's map", () => {
    const keys = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "v"]));
    expect(boundedRecord(z.string()).safeParse(keys(50)).success).toBe(true);
    expect(boundedRecord(z.string()).safeParse(keys(51)).success).toBe(false);
    expect(boundedRecord(z.string()).safeParse({ ["x".repeat(101)]: "v" }).success).toBe(false);
  });
});
