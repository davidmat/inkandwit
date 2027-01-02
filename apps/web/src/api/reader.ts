/** The calls of the API for an open item: its text, its player, its highlights and its notes. */
import { unwrap } from "@library/api-client";
import {
  type CreateCapture,
  type CreateHighlight,
  type CreateNote,
  type Highlight,
  HighlightCreated,
  Item,
  ItemContent,
  ItemEnrichment,
  ItemHighlights,
  ItemMedia,
  type ItemReport,
  ItemReportState,
  LinkList,
  Note,
  PdfLayout,
  type PlaceUpdate,
  type ProgressUpdate,
} from "@library/schema";
import { type Core, json } from "./core";

/** A file as it comes in: its first bytes at once, and any part of it when it is asked for. */
export interface OpenFile {
  /** How many bytes it has, or null where the answer did not say. */
  size: number | null;
  /** The file from its beginning. Cancelled, no more of it comes. */
  stream: ReadableStream<Uint8Array>;
  /** The bytes from `begin` up to `end`, which is not among them. */
  part(begin: number, end: number): Promise<Uint8Array>;
}

export interface ReaderApi {
  /**
   * Asks for an item, its content and its highlights ahead of the reader, which takes the answers
   * if it opens within a few seconds (decision 411). Stand-in APIs can leave it out.
   */
  prefetchItem?(id: string): void;
  /** The player, transcript state and visual pass of a video or audio item. */
  media(id: string): Promise<ItemMedia>;
  /** Asks for an item's transcript (again). */
  requestTranscript(id: string): Promise<void>;
  /** Asks for the transcript of a video or a recording in an item's text, by its address. */
  requestBlockTranscript(id: string, src: string): Promise<void>;
  /** Asks for the visual pass over a video. */
  requestVisualPass(id: string): Promise<void>;
  /** Asks again for the description of a capture that could not be made. */
  describeCapture(highlightId: string): Promise<void>;
  /** Where a PDF's text is on its pages. */
  layout(id: string): Promise<PdfLayout>;
  /** An item's stored file (a PDF's original). */
  file(id: string): Promise<ArrayBuffer>;
  /** The same file to read while it comes in (decision 1886). */
  openFile(id: string): Promise<OpenFile>;
  /** The item's share with the admin (Report a problem), or the admin's answer to its last. */
  itemReport(id: string): Promise<ItemReportState>;
  /** Shares the item with the admin for thirty days, with what is wrong with it. */
  reportItem(id: string, note: string): Promise<ItemReport>;
  /** Stops sharing the item with the admin. */
  stopItemReport(id: string): Promise<void>;
  getItem(id: string): Promise<Item>;
  getContent(id: string): Promise<ItemContent>;
  /** `keepalive` lets the request finish while the page unloads. */
  saveProgress(id: string, update: ProgressUpdate, keepalive?: boolean): Promise<Item>;
  /** Where the member is in a long video or recording of the item's body (decision 1055). */
  savePlace(id: string, place: PlaceUpdate): Promise<void>;
  /** Records the opening; a resurfaced archived item comes back to Reading. */
  opened(id: string): Promise<Item>;
  listHighlights(itemId: string): Promise<ItemHighlights>;
  createHighlight(
    itemId: string,
    highlight: CreateHighlight,
  ): Promise<{ highlight: Highlight; note: Note | null }>;
  /** Captures an image, a PDF region or a video moment (decision 217). */
  createCapture(
    itemId: string,
    capture: CreateCapture,
  ): Promise<{ highlight: Highlight; note: Note | null }>;
  /** Where a capture's stored image is served, for an `<img>`. */
  captureMediaUrl(highlightId: string): string;
  deleteHighlight(id: string): Promise<void>;
  addNote(note: CreateNote): Promise<Note>;
  editNote(id: string, body: string): Promise<Note>;
  deleteNote(id: string): Promise<void>;
  getEnrichment(id: string): Promise<ItemEnrichment>;
  /** Has the item summarised and organised again. */
  enrich(id: string): Promise<void>;
  itemLinks(id: string): Promise<LinkList>;
  dismissLink(id: string): Promise<void>;
}

export const readerApi = ({ client, id, ask, baseUrl }: Core): ReaderApi => ({
  prefetchItem(itemId) {
    const ahead = { ...id(itemId), fetch: ask };
    for (const call of [
      client.GET("/items/{id}", ahead),
      client.GET("/items/{id}/content", ahead),
      client.GET("/items/{id}/highlights", ahead),
    ])
      call.catch(() => {});
  },
  async media(itemId) {
    return ItemMedia.parse(await unwrap(client.GET("/items/{id}/media", id(itemId))));
  },
  async requestTranscript(itemId) {
    await unwrap(client.POST("/items/{id}/transcript", id(itemId)));
  },
  async requestBlockTranscript(itemId, src) {
    await unwrap(client.POST("/items/{id}/media/transcript", { ...id(itemId), body: { src } }));
  },
  async requestVisualPass(itemId) {
    await unwrap(client.POST("/items/{id}/visual-pass", id(itemId)));
  },
  async describeCapture(highlightId) {
    await unwrap(client.POST("/highlights/{id}/describe", id(highlightId)));
  },
  async layout(itemId) {
    return PdfLayout.parse(await unwrap(client.GET("/items/{id}/layout", id(itemId))));
  },
  async file(itemId) {
    return unwrap(client.GET("/items/{id}/file", { ...id(itemId), parseAs: "arrayBuffer" }));
  },
  async openFile(itemId) {
    const whole = client.GET("/items/{id}/file", { ...id(itemId), parseAs: "stream" });
    const stream = (await unwrap(whole)) as unknown as ReadableStream<Uint8Array>;
    const size = Number((await whole).response.headers.get("Content-Length"));
    return {
      size: size > 0 ? size : null,
      stream,
      async part(begin, end) {
        const call = client.GET("/items/{id}/file", {
          ...id(itemId),
          parseAs: "arrayBuffer",
          headers: { Range: `bytes=${begin}-${end - 1}` },
        });
        const bytes = new Uint8Array((await unwrap(call)) as unknown as ArrayBuffer);
        // A copy kept on the device is answered whole, whatever part was asked for.
        const part = (await call).response.status === 206 ? bytes : bytes.slice(begin, end);
        if (part.length !== end - begin) throw new Error("The wrong part of the file came.");
        return part;
      },
    };
  },
  async itemReport(itemId) {
    return ItemReportState.parse(await unwrap(client.GET("/items/{id}/report", id(itemId))));
  },
  async reportItem(itemId, note) {
    const { report } = ItemReportState.parse(
      await unwrap(client.POST("/items/{id}/report", { ...id(itemId), body: { note } })),
    );
    if (!report) throw new Error("The page was not shared.");
    return report;
  },
  async stopItemReport(itemId) {
    await unwrap(client.DELETE("/items/{id}/report", id(itemId)));
  },
  async getItem(itemId) {
    return Item.parse(await unwrap(client.GET("/items/{id}", id(itemId))));
  },
  async getContent(itemId) {
    return ItemContent.parse(await unwrap(client.GET("/items/{id}/content", id(itemId))));
  },
  async saveProgress(itemId, update, keepalive = false) {
    return Item.parse(
      await unwrap(
        client.PUT("/items/{id}/progress", { ...id(itemId), body: json(update), keepalive }),
      ),
    );
  },
  async savePlace(itemId, place) {
    await unwrap(client.PUT("/items/{id}/media/place", { ...id(itemId), body: json(place) }));
  },
  async opened(itemId) {
    return Item.parse(await unwrap(client.POST("/items/{id}/opened", id(itemId))));
  },
  async listHighlights(itemId) {
    return ItemHighlights.parse(await unwrap(client.GET("/items/{id}/highlights", id(itemId))));
  },
  async createHighlight(itemId, highlight) {
    return HighlightCreated.parse(
      await unwrap(client.POST("/items/{id}/highlights", { ...id(itemId), body: json(highlight) })),
    );
  },
  async createCapture(itemId, capture) {
    return HighlightCreated.parse(
      await unwrap(client.POST("/items/{id}/captures", { ...id(itemId), body: json(capture) })),
    );
  },
  captureMediaUrl(highlightId) {
    return `${baseUrl.replace(/\/$/, "")}/highlights/${encodeURIComponent(highlightId)}/media`;
  },
  async deleteHighlight(highlightId) {
    await unwrap(client.DELETE("/highlights/{id}", id(highlightId)));
  },
  async addNote(note) {
    return Note.parse(await unwrap(client.POST("/notes", { body: json(note) })));
  },
  async editNote(noteId, body) {
    return Note.parse(await unwrap(client.PATCH("/notes/{id}", { ...id(noteId), body: { body } })));
  },
  async deleteNote(noteId) {
    await unwrap(client.DELETE("/notes/{id}", id(noteId)));
  },
  async getEnrichment(itemId) {
    return ItemEnrichment.parse(await unwrap(client.GET("/items/{id}/enrichment", id(itemId))));
  },
  async enrich(itemId) {
    await unwrap(client.POST("/items/{id}/enrich", id(itemId)));
  },
  async itemLinks(itemId) {
    return LinkList.parse(await unwrap(client.GET("/items/{id}/links", id(itemId))));
  },
  async dismissLink(linkId) {
    await unwrap(client.PATCH("/links/{id}", { ...id(linkId), body: { dismissed: true } }));
  },
});
