import { describe, expect, it } from "vitest";
import { parseCaptureList } from "./capture-corpus.ts";
import { parseFeedList } from "./capture-feeds.ts";
import { checkAddress, checkSlug } from "./capture-rules.ts";

describe("capture lists (#253)", () => {
  it("takes plain slugs and public web addresses", () => {
    expect(checkSlug("simon-willison-2024")).toBe("simon-willison-2024");
    expect(checkAddress("https://example.com/a").href).toBe("https://example.com/a");
    expect(parseFeedList("jvns blog https://jvns.ca/atom.xml")).toEqual([
      { slug: "jvns", category: "blog", url: "https://jvns.ca/atom.xml" },
    ]);
  });

  it("refuses a slug that leaves its corpus", () => {
    for (const slug of ["../apps", "a/b", "..", ".hidden", "UPPER"])
      expect(() => checkSlug(slug), slug).toThrow(/bad slug/);
    expect(() => parseCaptureList("../../apps/api article https://example.com/")).toThrow(
      /bad slug/,
    );
  });

  it("refuses addresses that are not named public web hosts", () => {
    for (const address of [
      "file:///etc/passwd",
      "http://169.254.169.254/latest/meta-data",
      "http://127.1/",
      "http://[::1]/",
      "http://localhost:8787/",
      "http://metadata.google.internal/",
      "http://intranet/",
    ])
      expect(() => checkAddress(address), address).toThrow();
    expect(() => parseFeedList("x blog http://10.0.0.1/feed")).toThrow(/public host/);
  });
});
