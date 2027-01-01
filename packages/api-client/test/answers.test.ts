/**
 * An answer of the API only grows (decision 1643): what a device kept last month is read by the
 * app of today, and a tab from yesterday reads the API of today. `answers.json` holds every field
 * the answers had. `pnpm --filter @library/api-client generate` adds what is new to it, and refuses
 * what would break a reader of another day.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { answersShape, breaks, type Shape } from "@library/schema/answers";
import { describe, expect, it } from "vitest";

const FILE = new URL("../answers.json", import.meta.url);

/**
 * Breaking changes made on purpose: the place and the decision that says why nothing kept and no
 * open tab is harmed. A line may go once `answers.json` holds the change.
 */
const ALLOWED: Record<string, string> = {};

describe("the answers of the API", () => {
  const now = answersShape();
  const before = JSON.parse(readFileSync(FILE, "utf8")) as Shape;
  const broken = breaks(before, now).filter(({ place }) => !(place in ALLOWED));

  it("can be read by an app, and from a kept copy, of another day", () => {
    expect(
      broken.map(({ place, why }) => `${place} ${why}`),
      "Give a new field a default or make it optional, and take nothing away (docs/architecture.md)",
    ).toEqual([]);
  });

  it("are all written down in answers.json", () => {
    if (process.env.UPDATE_GENERATED && broken.length === 0) {
      writeFileSync(FILE, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now, "Run `pnpm --filter @library/api-client generate` and commit answers.json").toEqual(
      before,
    );
  });
});

describe("what breaks a reader of another day", () => {
  const before: Shape = {
    Item: "object",
    "Item.title": "null | string",
    "Item.type": '"article" | "video"',
    "Item.note": "may be missing, string",
    "Item.size": "integer",
  };
  const places = (change: Shape, without: string[] = []) => {
    const now = { ...before, ...change };
    for (const place of without) delete now[place];
    return breaks(before, now).map(({ place }) => place);
  };

  it("names a new field that has no default, and one that is gone", () => {
    expect(places({ "Item.reason": "null | string" })).toEqual(["Item.reason"]);
    expect(places({ "Item.tags": "list", "Item.tags[]": "string" })).toEqual(["Item.tags"]);
    expect(places({}, ["Item.title"])).toEqual(["Item.title"]);
  });

  it("names a field that has to be there now, may be null now, or takes a value no more", () => {
    expect(places({ "Item.note": "string" })).toEqual(["Item.note"]);
    expect(places({ "Item.type": '"article" | "video" | null' })).toEqual(["Item.type"]);
    expect(places({ "Item.type": '"article"' })).toEqual(["Item.type"]);
    expect(places({ "Item.title": "string" })).toEqual(["Item.title"]);
  });

  it("lets an answer grow", () => {
    expect(
      places({
        "Item.reason": "may be missing, null | string",
        "Item.type": '"article" | "book" | "video"',
        "Item.size": "number",
        "Item.tags": "may be missing, list",
        "Item.tags[]": "string",
        Note: "object",
        "Note.text": "string",
      }),
    ).toEqual([]);
  });
});
