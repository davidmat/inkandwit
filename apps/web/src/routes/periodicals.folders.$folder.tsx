import { createFileRoute } from "@tanstack/react-router";

/** One folder's entries; drawn by the Feeds page (`periodicals.tsx`). */
export const Route = createFileRoute("/periodicals/folders/$folder")({ component: () => null });
