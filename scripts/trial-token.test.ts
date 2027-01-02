import { describe, expect, it } from "vitest";
import { trialEnds, trialTrouble, WARN_DAYS } from "./trial-token.ts";

const at = new Date("2027-01-01T12:00:00Z");
const inDays = (days: number) => new Date(at.getTime() + days * 86_400_000);

/** A token as Chrome's page hands them out, with a signature of zeros. */
function token(payload: unknown): string {
  const json = Buffer.from(JSON.stringify(payload));
  const head = Buffer.alloc(69);
  head[0] = 3;
  head.writeUInt32BE(json.length, 65);
  return Buffer.concat([head, json]).toString("base64");
}
const until = (ends: Date) =>
  token({
    origin: "https://members.inkandwit.app:443",
    feature: "WebMCP",
    expiry: Math.floor(ends.getTime() / 1000),
  });
const page = (content: string) =>
  `<html><head><meta http-equiv="origin-trial" content="${content}"><meta charset="UTF-8"></head>`;

describe("the end of Chrome's trial token", () => {
  it("is read from the token itself", () => {
    expect(trialEnds(until(inDays(90)))).toEqual(inDays(90));
    for (const bad of ["", "no token", token("words"), token(null), token({ expiry: "soon" })])
      expect(trialEnds(bad), bad).toBeNull();
  });

  it("is told of three weeks ahead, and once it is over", () => {
    expect(trialTrouble(page(until(inDays(WARN_DAYS + 1))), at)).toBeNull();
    expect(trialTrouble(page(until(inDays(WARN_DAYS - 1))), at)).toBe(
      "The token ends on 2027-01-21.",
    );
    expect(trialTrouble(page(until(inDays(-1))), at)).toBe("The token ended on 2026-12-31.");
    expect(trialTrouble(page("AAAA"), at)).toContain("cannot be read");
    expect(trialTrouble("<html><head></head></html>", at)).toBeNull();
  });
});
