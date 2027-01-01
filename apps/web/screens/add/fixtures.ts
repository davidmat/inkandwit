/** The demo library's part for Add and Search. */
import type { SearchResult } from "@library/schema";
import { QUOTE_2 } from "../reader/fixtures.ts";

export const SEARCH: SearchResult[] = [
  {
    kind: "page",
    id: "pg1",
    itemId: null,
    title: "Agent scaffolding",
    snippet: "The tools, prompts and checks built around a model so that it can act.",
    pageKind: "concept",
    matchedBy: ["keyword", "meaning"],
    score: 0.92,
  },
  {
    kind: "highlight",
    id: "h2",
    itemId: "a1",
    title: "The bitter lesson, revisited",
    snippet: QUOTE_2,
    matchedBy: ["meaning"],
    score: 0.81,
  },
  {
    kind: "item",
    id: "t1",
    itemId: "t1",
    title: "Thread: why every agent needs an undo button",
    snippet: "Every action an agent takes should be logged with enough to undo it.",
    matchedBy: ["keyword"],
    score: 0.77,
  },
  {
    kind: "note",
    id: "n1",
    itemId: "a1",
    title: "The bitter lesson, revisited",
    snippet: "This is the argument for keeping the Librarian's tools small and replaceable.",
    matchedBy: ["keyword"],
    score: 0.7,
  },
];
