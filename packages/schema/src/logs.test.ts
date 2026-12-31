import { describe, expect, it } from "vitest";
import { clean, cleanLogs } from "./logs";

describe("what a Worker writes in its log", () => {
  it("has no address and no quoted words of an error, and keeps where it came from", () => {
    const error = new TypeError('no page "My diary" at https://ann.example/diary?q=1');
    Object.assign(error, { url: "https://ann.example/diary", cause: new Error("ann.example") });
    const cleaned = clean(error) as Error;
    expect(cleaned.message).toBe("no page [text] at [address]");
    expect(cleaned.name).toBe("TypeError");
    expect(cleaned.stack).toMatch(/^TypeError: no page \[text\] at \[address\]\n\s+at /);
    expect(cleaned.stack).toContain("logs.test.ts");
    expect(JSON.stringify([cleaned.stack, cleaned.message, { ...cleaned }])).not.toMatch(
      /diary|ann/,
    );
    expect(cleaned.cause).toBeUndefined();
  });

  it("drops a stack that does not hold the message, which could be another one", () => {
    const error = new Error("one");
    error.stack = "Error: My diary\n    at x (y.js:1:1)";
    expect((clean(error) as Error).stack).toBe("Error: one");
  });

  it("cleans what stands inside a thing, and leaves the program's own events whole", () => {
    expect(clean({ a: ["see https://ann.example/x"], n: 3 })).toEqual({
      a: ["see [address]"],
      n: 3,
    });
    const event = { message: "m", "event.name": "web.error", frame: "index-abc.js:1:2" };
    expect(clean(event)).toBe(event);
  });

  it("keeps what is no plain object readable, and the program's own files", () => {
    const day = new Date(0);
    expect(clean({ day, at: new URL("https://ann.example/x") })).toEqual({ day, at: "[address]" });
    expect(clean(new Map([["a", 1]]))).toBe("[object Map]");
    expect(clean("ann.example failed in index.js and pages.ts")).toBe(
      "[site] failed in index.js and pages.ts",
    );
  });

  it("holds for every level of the console", () => {
    const written: unknown[][] = [];
    const write = (...words: unknown[]) => void written.push(words);
    const target = { debug: write, error: write, info: write, log: write, warn: write };
    cleanLogs(target);
    for (const level of ["debug", "error", "info", "log", "warn"] as const)
      target[level]("at https://ann.example/x", 1);
    expect(written).toEqual(Array(5).fill(["at [address]", 1]));
  });
});
