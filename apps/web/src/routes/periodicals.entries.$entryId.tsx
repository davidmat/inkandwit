import { createFileRoute } from "@tanstack/react-router";

/**
 * An open entry, with the list it came from in the search parameters; drawn by the Feeds
 * page (`periodicals.tsx`).
 */
export const Route = createFileRoute("/periodicals/entries/$entryId")({ component: () => null });
