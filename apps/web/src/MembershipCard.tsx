/**
 * The membership card at the top of the Membership page (decision 390): a Riso-printed library
 * card with a holographic foil that follows the pointer, or the phone's tilt, and a back side.
 * The tilt, foil and grain are drawn by `membership-card.css` from four custom properties that
 * this component sets on every animation frame: `--mx` and `--my` (where the light comes from,
 * -1 to 1), and `--hyp` (how far from the centre, 0 to 1). With reduced motion they are fixed and
 * nothing moves.
 */
import type { MembershipCard as Card } from "@library/schema";
import { useEffect, useRef, useState } from "react";
import type { Api } from "./api";
import "./membership-card.css";
import { Wordmark } from "./Wordmark";

/** Codabar, the barcode library cards have used for decades: 4 bars and 3 spaces, 1 is wide. */
const CODABAR: Record<string, string> = {
  "0": "0000011",
  "1": "0000110",
  "2": "0001001",
  "3": "1100000",
  "4": "0010010",
  "5": "1000010",
  "6": "0100001",
  "7": "0100100",
  "8": "0110000",
  "9": "1001000",
  A: "0011010",
  B: "0101001",
};

/** The bars of a Codabar code for `digits`, between the start A and the stop B. */
export function codabar(digits: string): { x: number; w: number }[] {
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  for (const char of `A${digits}B`) {
    const pattern = CODABAR[char];
    if (!pattern) throw new Error(`Codabar has no ${char}`);
    [...pattern].forEach((bit, i) => {
      const w = bit === "1" ? 3 : 1;
      if (i % 2 === 0) bars.push({ x, w });
      x += w;
    });
    x += 1;
  }
  return bars;
}

const pad = (n: number, size: number) => String(n).padStart(size, "0");

/** The card's number as printed: the year the member joined, then their place among members. */
export const cardDigits = (card: Card) =>
  `2${new Date(card.memberSince).getFullYear()}${pad(card.memberNumber, 5)}`;

function Barcode({ digits }: { digits: string }) {
  const bars = codabar(digits);
  const width = bars.reduce((end, b) => Math.max(end, b.x + b.w), 0);
  return (
    <svg
      className="mc-barcode"
      viewBox={`0 0 ${width} 20`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Barcode ${digits}`}
    >
      {bars.map((b) => (
        <rect key={b.x} x={b.x} y={0} width={b.w} height={20} />
      ))}
    </svg>
  );
}

/** The app's mark (decision 350): three book spines, the last one leaning. */
function Spines({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" aria-hidden="true">
      <rect x="12" y="17" width="10" height="33" rx="1.5" />
      <rect x="24.5" y="12" width="10" height="38" rx="1.5" />
      <rect x="37" y="18" width="10" height="33" rx="1.5" transform="rotate(-16 42 50)" />
    </svg>
  );
}

/** The foil seal, its words running round the edge. */
function Seal({ year }: { year: number }) {
  return (
    <div className="mc-seal" aria-hidden="true">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <defs>
          <path id="mc-seal-ring" d="M50 50 m-38 0 a38 38 0 1 1 76 0 a38 38 0 1 1 -76 0" />
        </defs>
        <text>
          <textPath href="#mc-seal-ring" textLength={234} lengthAdjust="spacing">
            MEMBER IN GOOD STANDING · EST. {year} · READ WIDELY ·
          </textPath>
        </text>
      </svg>
      <Spines className="mc-seal-mark" />
    </div>
  );
}

const number = (n: number) => n.toLocaleString();

/** Pointer, tilt and idle drift, written straight to the card's style: no React render per frame. */
function useFoil(card: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const write = (x: number, y: number) => {
      el.style.setProperty("--mx", x.toFixed(4));
      el.style.setProperty("--my", y.toFixed(4));
      el.style.setProperty("--hyp", Math.min(1, Math.hypot(x, y)).toFixed(4));
    };
    const target = { x: 0, y: 0 };
    const current = { x: 0, y: 0 };
    let raf = 0;
    let held = false;
    let lastInput = -Infinity;
    let visible = true;

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      if (!visible || document.hidden) return;
      let { x, y } = target;
      // Left alone, the card turns slowly in the light, so the foil is never still.
      if (!held && t - lastInput > 1400) {
        x = Math.sin(t / 2600) * 0.45;
        y = Math.cos(t / 3400) * 0.3;
      }
      current.x += (x - current.x) * 0.09;
      current.y += (y - current.y) * 0.09;
      write(current.x, current.y);
    };
    const clamp = (v: number) => Math.max(-1, Math.min(1, v));
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      target.x = clamp(((e.clientX - r.left) / r.width) * 2 - 1);
      target.y = clamp(((e.clientY - r.top) / r.height) * 2 - 1);
      held = true;
      lastInput = performance.now();
    };
    const onLeave = () => {
      held = false;
      target.x = 0;
      target.y = 0;
      lastInput = performance.now();
    };
    // A phone held at about 40 degrees is the card face on.
    const onTilt = (e: DeviceOrientationEvent) => {
      if (e.gamma === null || e.beta === null) return;
      target.x = clamp(e.gamma / 25);
      target.y = clamp((e.beta - 40) / 25);
      held = true;
      lastInput = performance.now();
    };
    const observer =
      "IntersectionObserver" in window
        ? new IntersectionObserver(([entry]) => {
            visible = entry?.isIntersecting ?? true;
          })
        : null;

    const start = () => {
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerleave", onLeave);
      window.addEventListener("deviceorientation", onTilt);
      observer?.observe(el);
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("deviceorientation", onTilt);
      observer?.disconnect();
    };
    const apply = () => {
      stop();
      if (reduce?.matches) write(0.4, -0.3);
      else start();
    };
    apply();
    reduce?.addEventListener?.("change", apply);
    return () => {
      stop();
      reduce?.removeEventListener?.("change", apply);
    };
  }, [card]);
}

/** iOS asks before a page may read the phone's tilt; the first tap on the card asks. */
function askForTilt() {
  const D = (window as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } })
    .DeviceOrientationEvent;
  if (typeof D?.requestPermission === "function") D.requestPermission().catch(() => {});
}

function Front({ card }: { card: Card }) {
  const since = new Date(card.memberSince);
  return (
    <div className="mc-face mc-front">
      <div className="mc-ink" aria-hidden="true">
        <Spines className="mc-ghost" />
      </div>
      <div className="mc-content">
        <header className="mc-head">
          <span className="mc-mark">
            <Spines className="mc-mark-pink" />
            <Spines className="mc-mark-white" />
          </span>
          <Wordmark misregistered className="mc-brand" />
          <span className="mc-kind">Membership card</span>
        </header>
        <p className="mc-name">{card.name}</p>
        <dl className="mc-facts">
          <div>
            <dt>Member since</dt>
            <dd>{since.toLocaleDateString(undefined, { month: "short", year: "numeric" })}</dd>
          </div>
          <div>
            <dt>No.</dt>
            <dd>{pad(card.memberNumber, 5)}</dd>
          </div>
        </dl>
        <dl className="mc-stats">
          <div>
            <dt>Items</dt>
            <dd>{number(card.items)}</dd>
          </div>
          <div>
            <dt>Highlights</dt>
            <dd>{number(card.highlights)}</dd>
          </div>
          <div>
            <dt>Encyclopedia pages</dt>
            <dd>{number(card.pages)}</dd>
          </div>
        </dl>
        <Seal year={since.getFullYear()} />
      </div>
      <div className="mc-holo" aria-hidden="true" />
      <div className="mc-glare" aria-hidden="true" />
      <div className="mc-grain" aria-hidden="true" />
    </div>
  );
}

function Back({ card }: { card: Card }) {
  const digits = cardDigits(card);
  return (
    <div className="mc-face mc-back">
      <div className="mc-stripe" aria-hidden="true" />
      <div className="mc-content mc-back-content">
        <div className="mc-signature">
          <span className="mc-signature-label">Signature of member</span>
          <span className="mc-signature-name">{card.name}</span>
        </div>
        <ul className="mc-terms">
          <li>Borrowing privileges: unlimited.</li>
          <li>Late fees: none, ever.</li>
          <li>Admits the bearer to every shelf, the Encyclopedia and the Librarian's desk.</li>
          <li>Understanding is not transferable.</li>
        </ul>
        <div className="mc-sticker" aria-hidden="true">
          <Spines />
        </div>
        <div className="mc-code">
          <Barcode digits={digits} />
          <span className="mc-digits">{digits.replace(/^(\d)(\d{4})(\d+)$/, "$1 $2 $3")}</span>
        </div>
      </div>
      <div className="mc-holo mc-holo-sticker" aria-hidden="true" />
      <div className="mc-glare" aria-hidden="true" />
      <div className="mc-grain" aria-hidden="true" />
    </div>
  );
}

/** The membership card, with a Turn over button for the keyboard and screen readers. */
export function MembershipCardSection({ api }: { api: Api }) {
  const [card, setCard] = useState<Card | null>(null);
  const [failed, setFailed] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useFoil(ref);
  useEffect(() => {
    api.membershipCard().then(setCard, () => setFailed(true));
  }, [api]);
  if (failed) return null;
  const turn = () => {
    askForTilt();
    setFlipped((f) => !f);
  };
  return (
    <section aria-labelledby="member-card" id="card-section" className="mc-section">
      <h2 id="member-card" className="visually-hidden">
        Your membership card
      </h2>
      <div className="mc-stage">
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: the Turn button below is the keyboard's way to flip the card. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a click anywhere on the card flips it, as the button does. */}
        <div
          ref={ref}
          className="mc"
          data-flipped={flipped ? "true" : "false"}
          aria-busy={card ? undefined : true}
          onClick={card ? turn : undefined}
        >
          <div className="mc-lift">
            <div className="mc-flipper">
              {card ? (
                <>
                  <Front card={card} />
                  <Back card={card} />
                </>
              ) : (
                <div className="mc-face mc-front mc-loading" />
              )}
            </div>
          </div>
        </div>
      </div>
      {card ? (
        <button type="button" className="small mc-turn" onClick={turn}>
          {flipped ? "Show the front" : "Turn the card over"}
        </button>
      ) : null}
    </section>
  );
}
