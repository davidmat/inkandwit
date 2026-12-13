/**
 * The Ink & Wit wordmark (docs/brand.md, decision 581): "ink & wit" drawn as outlines from
 * `wordmark-path.ts`, which `pnpm --filter @library/scripts wordmark` writes. The front ink is
 * `currentColor`; with `misregistered`, the pink second ink is printed behind it, shifted right
 * and down. The sidebar and the top bar use one ink, so the page title keeps the screen's one
 * misregistration. Its accessible name is "Ink & Wit", so a link around it reads as the name.
 */
import { WORDMARK } from "./wordmark-path";

export function Wordmark({
  misregistered = false,
  className,
}: {
  misregistered?: boolean;
  className?: string;
}) {
  const { path, width, height, shiftX, shiftY } = WORDMARK;
  return (
    <svg
      className={className ? `wordmark-drawing ${className}` : "wordmark-drawing"}
      viewBox={`0 0 ${width + shiftX} ${height + shiftY}`}
      role="img"
      aria-label="Ink & Wit"
    >
      {misregistered ? (
        <path fill="var(--pink)" transform={`translate(${shiftX} ${shiftY})`} d={path} />
      ) : null}
      <path fill="currentColor" d={path} />
    </svg>
  );
}

/**
 * The full lockup (docs/brand.md, "Lockups"): the descriptor, the wordmark with its pink, a rule,
 * the tagline and the motto line. Once per surface, at the point of arrival: the signed-out card.
 */
export function Lockup() {
  return (
    <header className="lockup">
      <p className="lockup-small">An independent reading society</p>
      <h1 className="lockup-name">
        <Wordmark misregistered />
      </h1>
      <hr className="lockup-rule" />
      <p className="lockup-tagline">Read widely. Think for yourself.</p>
      <p className="lockup-small">Est. 2026 · Sapere aude</p>
    </header>
  );
}
