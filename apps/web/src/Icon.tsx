/** Stroke icons for navigation. Decorative: the link or button around one carries the label. */
const PATHS = {
  queue: "M4 6h16M4 12h16M4 18h10",
  library: "M5 4v16M10 4v16M15 5l4 15",
  book: "M4 5h6a2 2 0 0 1 2 2v13a2 2 0 0 0-2-2H4zM20 5h-6a2 2 0 0 0-2 2v13a2 2 0 0 1 2-2h6z",
  bulletin: "M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0",
  pen: "M4 20l4-1 11-11-3-3L5 16z",
  chat: "M4 5h16v11H9l-5 4z",
  search: "M16 16l4.5 4.5M5 11a6 6 0 1 0 12 0a6 6 0 1 0 -12 0",
  plus: "M12 5v14M5 12h14",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  close: "M6 6l12 12M18 6L6 18",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  external: "M14 5h5v5M19 5l-8 8M10 7H5v12h12v-5",
  periodicals: "M5 5a14 14 0 0 1 14 14M5 11a8 8 0 0 1 8 8M5 18.5h.01",
  collection: "M4 7h16v12H4zM7 4h10M6 10h12",
  back: "M15 6l-6 6 6 6",
  check: "M5 12l5 5 9-10",
  archive: "M4 7h16M5 7v12h14V7M10 11h4",
  info: "M12 11v5M12 8h.01M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
  refresh: "M20 5v5h-5M4 19v-5h5M19.4 10A8 8 0 0 0 6 6.6L4 9M4.6 14A8 8 0 0 0 18 17.4l2-2.4",
  highlight: "M5 19h6M14 4l6 6-9 9H5v-6z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3.5 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      // It points where the page comes from, which is the other side in Arabic and Hebrew.
      className={name === "back" ? "icon-turns" : undefined}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
