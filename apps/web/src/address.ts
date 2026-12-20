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
