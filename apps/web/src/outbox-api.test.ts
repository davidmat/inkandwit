import type { Highlight, Note } from "@library/schema";
import { describe, expect, it } from "vitest";
import type { Change } from "./outbox";
import { givesUp, isWaiting, sendAgain } from "./outbox";
import { asWillBe } from "./outbox-api";

const highlight = (id: string) => ({ id, itemId: "a1" }) as Highlight;
const note = (id: string, targetId: string, body = "b") =>
  ({ id, itemId: null, targetType: "highlight", targetId, body }) as Note;
const change = (kind: Change["kind"], subject: string, shown?: unknown) =>
  ({ kind, subject, shown }) as Change;

describe("the outbox in the app", () => {
  it("shows an item's highlights and notes as they will be", () => {
    const shown = asWillBe(
      {
        highlights: [highlight("h1"), highlight("h2")],
        notes: [note("n1", "h1"), note("n2", "h2")],
      },
      "a1",
      [
        change("highlight", "a1", highlight("waiting-1")),
        change("note", "waiting-1", note("waiting-2", "waiting-1")),
        change("note", "other-item-highlight", note("waiting-3", "elsewhere")),
        change("note-edit", "n1", note("n1", "h1", "edited")),
        change("delete", "h2"),
      ],
    );
    expect(shown.highlights.map((h) => h.id)).toEqual(["h1", "waiting-1"]);
    expect(shown.notes.map((n) => `${n.id}:${n.body}`)).toEqual(["n1:edited", "waiting-2:b"]);
  });

  it("sends again only what may succeed later", () => {
    const answer = (status: number, headers: Record<string, string> = {}) =>
      new Response(null, { status, headers });
    expect(sendAgain(answer(503))).toBe(true);
    expect(sendAgain(answer(429))).toBe(true);
    expect(sendAgain(answer(409, { "Retry-After": "1" }))).toBe(true);
    expect(sendAgain(answer(409))).toBe(false);
    expect(sendAgain(answer(404))).toBe(false);
    expect(sendAgain(answer(422))).toBe(false);
  });

  it("tells a waiting id from a real one", () => {
    expect(isWaiting("waiting-1")).toBe(true);
    expect(isWaiting("h1")).toBe(false);
    expect(isWaiting(null)).toBe(false);
  });

  it("gives up a change the API keeps failing only after a day and five tries", () => {
    const day = 24 * 3600_000;
    const start = 1_000_000;
    expect(givesUp({ failures: 5, firstFailedAt: start }, start + day - 1)).toBe(false);
    expect(givesUp({ failures: 4, firstFailedAt: start }, start + 2 * day)).toBe(false);
    expect(givesUp({ failures: 5, firstFailedAt: start }, start + day)).toBe(true);
    expect(givesUp({}, start + 2 * day)).toBe(false);
  });
});
