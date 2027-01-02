import type { PDFDataRangeTransport } from "pdfjs-dist";
import { describe, expect, it, vi } from "vitest";
import type { OpenFile } from "./api/reader";
import { transportOf } from "./PdfView";

const SIZE = 2000;
const PART = 100;
const BYTES = Uint8Array.from({ length: SIZE }, (_, i) => i % 251);

/** What PDF.js would be handed, kept to look at. */
class Taken {
  ranges = new Map<number, Uint8Array>();
  requestDataRange(_begin: number, _end: number) {}
  onDataRange(begin: number, bytes: Uint8Array) {
    if (this.ranges.has(begin)) throw new Error("A part was handed over twice.");
    this.ranges.set(begin, bytes);
  }
}

/** A large file, read by its parts, whose parts come only when the test lets them. */
function largeFile(part: OpenFile["part"]) {
  let from = 0;
  const cancelled = vi.fn();
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (from >= SIZE) return controller.close();
        controller.enqueue(BYTES.slice(from, from + 300));
        from += 300;
      },
      cancel: cancelled,
    },
    { highWaterMark: 0 },
  );
  const { transport, opened, needing } = transportOf(
    Taken as unknown as typeof PDFDataRangeTransport,
    { size: SIZE, stream, part },
    SIZE,
    true,
  );
  const ask = (n: number) => transport.requestDataRange(SIZE - n * PART, SIZE - (n - 1) * PART);
  return {
    ask,
    opened,
    needing,
    cancelled,
    ranges: (transport as unknown as Taken).ranges,
    read: () => from,
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("a large PDF read by its parts", () => {
  it("takes nothing but its parts when it opens with a few, and lets go of the rest", async () => {
    const file = largeFile(async (begin, end) => BYTES.slice(begin, end));
    for (let n = 1; n <= 8; n++) file.ask(n);
    await settled();
    expect(file.ranges.size).toBe(8);
    expect(file.read()).toBe(0);
    file.opened();
    await settled();
    expect(file.cancelled).toHaveBeenCalled();
    for (let n = 9; n <= 15; n++) file.ask(n);
    await settled();
    expect(file.ranges.size).toBe(15);
    expect(file.read()).toBe(0);
  });

  it("comes in whole beside its parts when it needs many to open", async () => {
    const late: (() => void)[] = [];
    const file = largeFile(
      (begin, end) => new Promise((resolve) => late.push(() => resolve(BYTES.slice(begin, end)))),
    );
    for (let n = 1; n <= 9; n++) file.ask(n);
    await settled();
    // None of the parts came by itself: all were there once the whole file was.
    expect([...file.ranges.keys()].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 9 }, (_, i) => SIZE - 900 + i * PART),
    );
    for (const [begin, bytes] of file.ranges)
      expect(bytes).toEqual(BYTES.slice(begin, begin + PART));
    // The next is answered at once, and a part that comes late is not handed over again.
    file.ask(10);
    expect(file.ranges.has(SIZE - 1000)).toBe(true);
    for (const answer of late) answer();
    await settled();
    expect(file.ranges.size).toBe(10);
  });

  it("says when a part does not come, and asks for it again", async () => {
    let isAway = true;
    const file = largeFile(async (begin, end) => {
      if (isAway) throw new Error("away");
      return BYTES.slice(begin, end);
    });
    const never = new Promise(() => {});
    const first = expect(file.needing(never)).rejects.toThrow("did not come");
    file.ask(1);
    await first;
    isAway = false;
    void file.needing(never);
    await settled();
    expect(file.ranges.size).toBe(1);
  });
});
