/**
 * When the words of a Chat answer came by, at one place on their way to the reader (#994): where
 * the model's text reaches the Librarian's object, and where the route sends it on. One line in
 * the log at the end holds the two side by side: names and times, never a word of an answer.
 */
import type { LogEvent } from "@library/schema/logs";

export class Timing {
  private readonly from = Date.now();
  private first = 0;
  private last = 0;
  private pieces = 0;
  private longest = 0;

  constructor(private readonly place: "model" | "route") {}

  piece(): void {
    const at = Date.now();
    if (this.pieces++ === 0) this.first = at;
    else this.longest = Math.max(this.longest, at - this.last);
    this.last = at;
  }

  end(): void {
    if (!this.pieces) return;
    console.log({
      message: "A Chat answer's words, by when they came",
      "event.name": "answer.timing",
      place: this.place,
      // From when this place began to wait: the run's start, or the reader's.
      firstMs: String(this.first - this.from),
      overMs: String(this.last - this.first),
      pieces: String(this.pieces),
      longestGapMs: String(this.longest),
    } satisfies LogEvent);
  }
}
