/**
 * Words on their way into an address, written the way the router writes them. The router reads
 * each value of a query as JSON where it can: `2026` comes back a number, `1e3` as 1000, `true` as
 * a truth, and a phrase in quotes comes back without its quotes. Words that would be read as
 * anything but themselves go in quotes of their own, which is the router's rule for a string it
 * writes itself; all other words go as they are. Escaping for the address is the caller's.
 */
export function asTyped(words: string): string {
  try {
    JSON.parse(words);
    return JSON.stringify(words);
  } catch {
    return words;
  }
}

/**
 * The words a value of an address carries, for a page that reads its address itself. A value
 * `asTyped` wrote is read back to its words. Any other value is the words as they stand, which is
 * how an address written before this rule, or by hand, carries them: a phrase in quotes stays a
 * phrase in quotes.
 */
export function typedFrom(value: string): string {
  try {
    const read: unknown = JSON.parse(value);
    if (typeof read === "string" && asTyped(read) === value) return read;
  } catch {
    // Not JSON: the words themselves.
  }
  return value;
}
