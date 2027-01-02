/** The demo API's answers for an open item: its text, its player, its highlights and its notes. */

import { type BlockTranscript, type ItemReport, REPORT_DAYS } from "@library/schema";
import type { ReaderApi } from "../../src/api/reader.ts";
import * as F from "../fixtures.ts";
import { data, fail, found, never, ok, state } from "../state.ts";
import { PAPER, PAPER_FILE, PAPER_HIGHLIGHTS, PAPER_LAYOUT, PAPER_NOTES } from "./paper.ts";

/** The pages shared with the admin (Report a problem): one from the start, and what is reported. */
const shares = new Map<string, ItemReport>([[F.SHARED_ITEM, F.REPORT]]);

/** The players whose transcript was asked for: each is being made from then on. */
const asked = new Set<string>();

const bodyTranscripts = (id: string): BlockTranscript[] =>
  id === "mm1"
    ? F.MIXED_TRANSCRIPTS.map((t) => (asked.has(t.src) ? { ...t, status: "pending" } : t))
    : [];

export const readerDemo: ReaderApi = {
  media: (id) => {
    if (id === F.SILENT_ITEM.id) return ok(F.SILENT_MEDIA);
    return data(
      {
        itemId: id,
        player:
          id === "au1"
            ? { kind: "audio", src: "https://media.example.org/quiet-half.mp3" }
            : { kind: "youtube", videoId: "durable-vid1" },
        transcript: { status: "done", source: "captions", partial: false, error: null },
        visual: {
          status: "done",
          scenes: [
            { start: 0, end: 20, text: 'Title card: "Building durable agents on Workers"' },
            { start: 20, end: 60, text: "Slide: a diagram of an agent, its log and its tools" },
            { start: 60, end: 80, text: "Code on screen: a tool call wrapped in a step" },
          ],
          partial: false,
          error: null,
        },
        body: bodyTranscripts(id),
      },
      {
        itemId: id,
        player: null,
        transcript: { status: "pending", source: null, partial: false, error: null },
        visual: { status: "none", scenes: [], partial: false, error: null },
        body: [],
      },
    );
  },
  requestTranscript: () => ok(undefined),
  requestBlockTranscript: (_, src) => {
    asked.add(src);
    return ok(undefined);
  },
  requestVisualPass: () => ok(undefined),
  describeCapture: () => ok(undefined),
  layout: (id) => ok(id === "p1" ? PAPER_LAYOUT : { pages: [] }),
  file: (id) => (id === "p1" ? ok(PAPER_FILE.slice().buffer as ArrayBuffer) : fail()),
  openFile: async (id) => {
    const bytes = new Uint8Array(await readerDemo.file(id));
    return {
      size: bytes.length,
      stream: new Blob([bytes]).stream(),
      part: async (begin, end) => bytes.slice(begin, end),
    };
  },
  itemReport: (id) => {
    const report = shares.get(id) ?? null;
    return ok({
      report,
      answered: !report && id === F.ANSWERED_ITEM ? F.REPORT_ANSWER : null,
    });
  },
  reportItem: (id, note) => {
    const report: ItemReport = {
      id: `report-${id}`,
      note,
      createdAt: F.NOW,
      until: F.NOW + REPORT_DAYS * 86_400_000,
      openedAt: null,
    };
    shares.set(id, report);
    return ok(report);
  },
  stopItemReport: (id) => {
    shares.delete(id);
    return ok(undefined);
  },
  getItem: (id) =>
    state === "loading"
      ? never()
      : state === "error" || state === "offline"
        ? fail()
        : (async () => found(id))(),
  getContent: (id) =>
    ok({
      itemId: id,
      blocks:
        id === "v1"
          ? F.VIDEO
          : id === "mm1"
            ? F.MIXED
            : id === "mm2"
              ? F.DRAWN
              : id === "p1"
                ? PAPER
                : id === "e1"
                  ? F.BOOK
                  : id === "au1"
                    ? F.EPISODE
                    : F.ARTICLE,
      extractor: { name: "defuddle", version: "1" },
      quality: 0.9,
      ...(id === "e1" ? { missing: F.BOOK_MISSING } : {}),
    }),
  saveProgress: async (id) => found(id),
  savePlace: () => ok(undefined),
  opened: async (id) => found(id),
  listHighlights: (id) =>
    ok(
      id === "a1" && state !== "empty"
        ? { highlights: F.HIGHLIGHTS, notes: F.NOTES }
        : id === "p1"
          ? { highlights: PAPER_HIGHLIGHTS, notes: PAPER_NOTES }
          : { highlights: [], notes: [] },
    ),
  createHighlight: (itemId, body) =>
    ok({
      highlight: {
        id: "h-new",
        itemId,
        kind: "text" as const,
        capture: null,
        quote: body.quote,
        prefix: body.prefix ?? "",
        suffix: body.suffix ?? "",
        position: body.position ?? null,
        time: null,
        rects: null,
        createdAt: F.NOW,
        updatedAt: F.NOW,
      },
      note: null,
    }),
  createCapture: () => fail(),
  captureMediaUrl: (id) => `/screens-media/${id}.png`,
  deleteHighlight: () => ok(undefined),
  addNote: () => fail(),
  editNote: () => fail(),
  deleteNote: () => ok(undefined),
  getEnrichment: (id) =>
    ok(
      id === "a1"
        ? F.ENRICHMENT
        : { itemId: id, summary: null, keyPoints: [], whyItMatters: null, tags: [], topics: [] },
    ),
  enrich: () => ok(undefined),
  itemLinks: (id) => ok({ links: id === "a1" ? F.LINKS : [] }),
  dismissLink: () => ok(undefined),
};
