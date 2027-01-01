/**
 * When the token of a Chrome origin trial ends (decision 1865). A page that carries one that ended
 * is offered nothing and told nothing: the browser's agent just finds no tools. A token is base64
 * of a version, a signature of 64 bytes, a length of four bytes and JSON with `expiry` in seconds
 * (https://github.com/GoogleChrome/OriginTrials/blob/gh-pages/developer-guide.md). It is no
 * secret: every visitor's page carries it.
 */
const AHEAD_OF_JSON = 1 + 64;
/** How long before its end a token is reported: a new one is asked for by hand. */
export const WARN_DAYS = 21;

/** When a token ends, or null for something that is not a token. */
export function trialEnds(token: string): Date | null {
  const bytes = Buffer.from(token, "base64");
  if (bytes.length < AHEAD_OF_JSON + 4) return null;
  const from = AHEAD_OF_JSON + 4;
  try {
    const told = JSON.parse(
      bytes.toString("utf8", from, from + bytes.readUInt32BE(AHEAD_OF_JSON)),
    ) as { expiry?: unknown } | null;
    const ends = new Date(Number(told?.expiry ?? Number.NaN) * 1000);
    return Number.isNaN(ends.getTime()) ? null : ends;
  } catch {
    return null;
  }
}

/** The token a page of the web app carries, or null. */
export function tokenIn(html: string): string | null {
  const tag = html.match(/<meta\b[^>]*\bhttp-equiv="origin-trial"[^>]*>/i)?.[0];
  return tag?.match(/\bcontent="([^"]+)"/i)?.[1] ?? null;
}

/** What is to be said of a page's token: nothing while it is good for long enough, or is none. */
export function trialTrouble(html: string, at = new Date()): string | null {
  const token = tokenIn(html);
  if (!token) return null;
  const ends = trialEnds(token);
  if (!ends) return "The token in the page cannot be read, so Chrome will not take it either.";
  if (ends.getTime() - at.getTime() > WARN_DAYS * 86_400_000) return null;
  const day = ends.toISOString().slice(0, 10);
  return ends <= at ? `The token ended on ${day}.` : `The token ends on ${day}.`;
}
