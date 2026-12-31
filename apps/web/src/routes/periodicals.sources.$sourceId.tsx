import { createFileRoute } from "@tanstack/react-router";

/** One source's entries; drawn by the Feeds page (`periodicals.tsx`). */
export const Route = createFileRoute("/periodicals/sources/$sourceId")({ component: () => null });
