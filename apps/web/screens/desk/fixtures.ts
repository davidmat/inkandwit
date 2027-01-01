/** The demo library's part for the Writing desk: pitches and drafts. */
import type { Draft, Pitch } from "@library/schema";
import { DAY, HOUR, NOW } from "../make.ts";
import { QUOTE_1, QUOTE_2 } from "../reader/fixtures.ts";

/** A passage of "The bitter lesson, revisited" as a pitch or a draft cites it. */
const cited = (id: string, quote: string) => ({
  type: "highlight" as const,
  id,
  itemId: "a1",
  title: "The bitter lesson, revisited",
  url: "https://incompleteideas.net/bitter-lesson-revisited",
  quote,
  note: null,
});

export const PITCHES: Pitch[] = [
  {
    id: "pi1",
    // A sentence or two, as the Publicist writes it: the review found it set as a heading (#389).
    angle:
      "Most agent scaffolding is temporary: the next model absorbs it. The undo log is the part that lasts, because it is what lets a person trust the rest.",
    whyNow: "You highlighted both sides of this in the last week.",
    format: "linkedin",
    topic: "AI agents",
    claims: [
      {
        text: "Sutton's revisit calls scaffolding temporary.",
        sources: [cited("h2", QUOTE_2)],
      },
    ],
    // Two passages of one item, and a note on another: each item is named once.
    support: [
      cited("h1", QUOTE_1),
      cited("h2", QUOTE_2),
      {
        type: "note",
        id: "n7",
        itemId: "t1",
        title: "Thread: why every agent needs an undo button",
        url: "https://x.com/simonw/status/1",
        quote: null,
        note: "The log is the product: without it nobody lets the agent act.",
      },
    ],
    state: "ready",
    verdicts: [{ claim: 1, supported: true, reason: "The highlight says so." }],
    checkedAt: NOW - 3 * HOUR,
    withheldReason: null,
    draftId: null,
    createdAt: NOW - 4 * HOUR,
  },
];

export const DRAFTS: Draft[] = [
  {
    id: "dr1",
    pitchId: null,
    format: "article",
    topic: "Calm technology",
    title: "Software that leaves you alone",
    // Three marks, as they are stored: the editor shows them as [source 1] to [source 3] (#389).
    body: "# Software that leaves you alone\n\nCalm technology asks for attention only when it must. [item:a3]\n\nMost reading apps do the opposite. What they add to bring a reader back is the scaffolding a better product would not need. [highlight:h2]\n\nI turned every badge off in March and read more, not less. [note:n9]",
    citations: [
      {
        type: "item",
        id: "a3",
        itemId: "a3",
        title: "Designing calm technology",
        url: "https://calmtech.com",
        quote: null,
        note: null,
        owner: false,
        publishable: true,
      },
      { ...cited("h2", QUOTE_2), owner: false, publishable: true },
      {
        type: "note",
        id: "n9",
        itemId: "a3",
        title: "Designing calm technology",
        url: "https://calmtech.com",
        quote: null,
        note: "Badges off since March. Reading went up.",
        owner: true,
        publishable: true,
      },
    ],
    publishedAt: null,
    publishedUrl: null,
    createdAt: NOW - 3 * DAY,
    updatedAt: NOW - DAY,
  },
];

export type DraftT = Draft;
