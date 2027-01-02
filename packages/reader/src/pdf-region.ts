/**
 * Choosing a region of a PDF's page to capture (decision 217), in three ways: a drag, two presses
 * that each set a corner, or a frame moved and sized with the arrows (#897).
 */
import type { PageRect } from "@library/schema";

/** A frame under this share of the page, either way, is no region. */
const LEAST = 0.01;
/** Less movement than this, in pixels, between a press and its release is a press and no drag. */
const PRESS = 4;
/** How far one arrow moves or sizes the frame, as a share of the page. */
const STEP = 0.02;
/** The frame the keyboard starts with, as shares of the page. */
const FIRST = { w: 0.5, h: 0.2 };

interface Frame {
  box: HTMLElement;
  x: number;
  y: number;
  w: number;
  h: number;
}

const clamp = (n: number, most = 1) => Math.min(most, Math.max(0, n));
const percent = (n: number) => `${Math.round(n * 100)}%`;

/** Lets the member choose a region. `pages` are the pages' boxes; returns what stops it. */
export function chooseRegion(
  root: HTMLElement,
  pages: HTMLElement[],
  chosen: (rect: PageRect, page: HTMLElement) => void,
  cancelled: () => void,
): () => void {
  const doc = root.ownerDocument;
  /** The corner that was set first, and where the press that set it was. */
  let corner: { box: HTMLElement; x: number; y: number; at: [number, number] } | null = null;
  let isDown = false;
  let frame: Frame | null = null;
  let marquee: HTMLElement | null = null;

  const point = (box: HTMLElement, event: PointerEvent) => {
    const r = box.getBoundingClientRect();
    return {
      x: clamp((event.clientX - r.left) / (r.width || 1)),
      y: clamp((event.clientY - r.top) / (r.height || 1)),
    };
  };
  const show = (to: Frame | null) => {
    frame = to;
    if (!to) {
      marquee?.remove();
      marquee = null;
      return;
    }
    marquee ??= Object.assign(doc.createElement("div"), { className: "pdf-marquee" });
    if (marquee.parentNode !== to.box) to.box.append(marquee);
    Object.assign(marquee.style, {
      left: `${to.x * 100}%`,
      top: `${to.y * 100}%`,
      width: `${to.w * 100}%`,
      height: `${to.h * 100}%`,
    });
  };
  /** From the first corner to where the pointer is. */
  const stretch = (event: PointerEvent) => {
    if (!corner) return;
    const end = point(corner.box, event);
    show({
      box: corner.box,
      x: Math.min(corner.x, end.x),
      y: Math.min(corner.y, end.y),
      w: Math.abs(end.x - corner.x),
      h: Math.abs(end.y - corner.y),
    });
  };
  const finish = () => {
    if (!frame || frame.w < LEAST || frame.h < LEAST) return false;
    const { box, ...rect } = frame;
    const round = (n: number) => Math.round(n * 10000) / 10000;
    chosen(
      {
        page: pages.indexOf(box),
        x: round(rect.x),
        y: round(rect.y),
        w: round(rect.w),
        h: round(rect.h),
      },
      box,
    );
    return true;
  };

  const down = (event: PointerEvent) => {
    const box = (event.target as HTMLElement).closest<HTMLElement>(".pdf-page");
    if (!box || !root.contains(box)) return;
    event.preventDefault();
    isDown = true;
    // A second press on the same page sets the other corner; on another page it starts again.
    if (corner?.box === box) return stretch(event);
    corner = { box, ...point(box, event), at: [event.clientX, event.clientY] };
    stretch(event);
  };
  const up = (event: PointerEvent) => {
    if (!isDown || !corner) return;
    isDown = false;
    stretch(event);
    const [x, y] = corner.at;
    // Let go where it was pressed: the first corner stands, and waits for the second.
    if (Math.hypot(event.clientX - x, event.clientY - y) < PRESS) return;
    if (finish()) return;
    corner = null;
    show(null);
  };

  /** The page that fills most of the window. */
  const inView = () => {
    const height = doc.defaultView?.innerHeight ?? 0;
    const seen = (box: HTMLElement) => {
      const { top, bottom } = box.getBoundingClientRect();
      return Math.min(bottom, height) - Math.max(top, 0);
    };
    return pages.reduce(
      (most, box) => (seen(box) > seen(most) ? box : most),
      pages[0] as HTMLElement,
    );
  };
  const first = (): Frame => {
    const box = inView();
    const { top, height } = box.getBoundingClientRect();
    const middle = ((doc.defaultView?.innerHeight ?? 0) / 2 - top) / (height || 1);
    return {
      box,
      ...FIRST,
      x: (1 - FIRST.w) / 2,
      y: clamp(middle - FIRST.h / 2, 1 - FIRST.h),
    };
  };
  const arrow = (key: string, sizes: boolean) => {
    const [x, y] = (
      { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<
        string,
        [number, number]
      >
    )[key] as [number, number];
    const was = frame ?? first();
    const to = { ...was };
    // The first arrow only brings the frame.
    if (frame && sizes) {
      to.w = Math.max(STEP, clamp(was.w + x * STEP, 1 - was.x));
      to.h = Math.max(STEP, clamp(was.h + y * STEP, 1 - was.y));
    } else if (frame) {
      to.x = clamp(was.x + x * STEP, 1 - was.w);
      to.y = clamp(was.y + y * STEP, 1 - was.h);
    }
    corner = null;
    show(to);
    const shown = marquee as unknown as HTMLElement;
    shown.tabIndex = -1;
    shown.setAttribute("role", "img");
    shown.setAttribute(
      "aria-label",
      `Frame on page ${pages.indexOf(to.box) + 1}: ${percent(to.x)} from the left, ${percent(to.y)} from the top, ${percent(to.w)} wide, ${percent(to.h)} high`,
    );
    shown.focus({ preventScroll: true });
    shown.scrollIntoView?.({ block: "nearest" });
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape") return cancelled();
    if (/^Arrow(Left|Right|Up|Down)$/.test(event.key)) arrow(event.key, event.shiftKey);
    // Enter is the frame's once there is one; before, it presses what has the focus.
    else if (event.key !== "Enter" || !frame || corner || !finish()) return;
    event.preventDefault();
    event.stopPropagation();
  };

  root.classList.add("capturing");
  root.addEventListener("pointerdown", down);
  root.addEventListener("pointermove", stretch);
  root.addEventListener("pointerup", up);
  doc.addEventListener("keydown", key, true);
  return () => {
    root.removeEventListener("pointerdown", down);
    root.removeEventListener("pointermove", stretch);
    root.removeEventListener("pointerup", up);
    doc.removeEventListener("keydown", key, true);
    show(null);
    root.classList.remove("capturing");
  };
}
