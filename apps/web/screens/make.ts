/** What the demo library's parts are made with: its clock, an item and a paragraph. */
import type { Block, Item } from "@library/schema";

/** The clock the screens are drawn at (the harness fixes the browser's clock to it). */
export const NOW = Date.parse("2026-12-09T09:00:00Z");

export const HOUR = 3_600_000;

export const DAY = 24 * HOUR;

export function item(over: Partial<Item> & Pick<Item, "id" | "title">): Item {
  return {
    type: "article",
    url: `https://example.com/${over.id}`,
    author: null,
    publishedOn: null,
    site: "example.com",
    language: "en",
    status: "ready",
    error: null,
    shelf: "reading",
    shelfChangedAt: NOW - 2 * DAY,
    shelfChangedBy: "system",
    touchedAt: NOW - 2 * DAY,
    resurfaced: false,
    progress: "unread",
    readingOffset: null,
    readingFraction: 0,
    mediaPosition: null,
    mediaPlaces: [],
    page: null,
    triageScore: 0.6,
    notForPublication: false,
    doNotProcess: false,
    enrichment: "done",
    createdAt: NOW - 2 * DAY,
    updatedAt: NOW - 2 * DAY,
    ...over,
  };
}

export const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
