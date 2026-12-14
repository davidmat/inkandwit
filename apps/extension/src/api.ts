/**
 * The Library API, called from the service worker. The extension has no host permission, not even
 * for the API (decision 507): its calls are ordinary cross-origin requests, which the API allows
 * for the extension's chrome-extension:// origin, and they carry the extension's own session as a
 * bearer token (src/session.ts) instead of the web app's cookie.
 */
import { ApiError, createClient, unwrap } from "@library/api-client";
import {
  CAPTURE_MEDIA_TYPES,
  ChangePage,
  Collection,
  CollectionList,
  type CreateCapture,
  ExtensionSession,
  HighlightCreated,
  ItemCollections,
  ItemHighlights,
  MAX_CAPTURE_BYTES,
  Note,
  SaveResponse,
} from "@library/schema";
import { API_URL } from "./config";
import { forgetSession, keepSession, sessionToken } from "./session";

export { ApiError };

// Every call goes through the generated client (decision 204); answers are still checked with the
// schemas, so a changed API fails loudly here rather than deep in the extension.
const client = createClient(API_URL, {
  // No cookie is sent: without a host permission the browser would not send the web app's anyway.
  credentials: "omit",
  fetch: async (request: Request) => {
    const token = await sessionToken();
    if (token) request.headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(request);
    // A session the API no longer knows: forget it, so the owner is asked to connect again.
    if (response.status === 401 && token && token === (await sessionToken())) await forgetSession();
    return response;
  },
});
const id = (value: string) => ({ params: { path: { id: value } } });

export const api = {
  /** Exchanges the sign-in hand-off's code for the extension's session and keeps it. */
  connect: async (code: string) => {
    await keepSession(
      ExtensionSession.parse(await unwrap(client.POST("/extension/sessions", { body: { code } }))),
    );
  },
  save: async (url: string, html?: string) =>
    SaveResponse.parse(
      await unwrap(client.POST("/items", { body: html ? { url, html } : { url } })),
    ),
  highlights: async (itemId: string) =>
    ItemHighlights.parse(await unwrap(client.GET("/items/{id}/highlights", id(itemId)))),
  createHighlight: async (
    itemId: string,
    selector: { quote: string; prefix: string; suffix: string },
  ) =>
    HighlightCreated.parse(
      await unwrap(client.POST("/items/{id}/highlights", { ...id(itemId), body: selector })),
    ),
  /** Captures an image on the page (decision 217). */
  createCapture: async (itemId: string, capture: CreateCapture) =>
    HighlightCreated.parse(
      await unwrap(client.POST("/items/{id}/captures", { ...id(itemId), body: capture as never })),
    ),
  /** Collections; for an item (and the page's title), with suggestions (decision 200). */
  collections: async (forItem?: string, title?: string) =>
    CollectionList.parse(
      await unwrap(
        client.GET("/collections", {
          params: { query: forItem ? { for: forItem, ...(title ? { title } : {}) } : {} },
        }),
      ),
    ),
  createCollection: async (name: string) =>
    Collection.parse(await unwrap(client.POST("/collections", { body: { name } }))),
  itemCollections: async (itemId: string) =>
    ItemCollections.parse(await unwrap(client.GET("/items/{id}/collections", id(itemId)))),
  setItemCollections: async (itemId: string, collectionIds: string[]) =>
    ItemCollections.parse(
      await unwrap(
        client.PUT("/items/{id}/collections", { ...id(itemId), body: { collectionIds } }),
      ),
    ),
  addNote: async (itemId: string, body: string) =>
    Note.parse(
      await unwrap(client.POST("/notes", { body: { targetType: "item", targetId: itemId, body } })),
    ),
  editNote: async (noteId: string, body: string) =>
    Note.parse(await unwrap(client.PATCH("/notes/{id}", { ...id(noteId), body: { body } }))),
  changes: async (cursor: number) =>
    ChangePage.parse(
      await unwrap(client.GET("/changes", { params: { query: { cursor, limit: 500 } } })),
    ),
};

/**
 * Reads an image on a live page as the extension sees it (with the owner's cookies for that
 * site), for an image capture. Not an API call, but kept here with the extension's other network
 * access. Null when it cannot be read or is not a capturable image.
 */
export async function pageImage(src: string): Promise<{ mediaType: string; data: string } | null> {
  try {
    const response = await fetch(src, { credentials: "include" });
    if (!response.ok) return null;
    const mediaType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
    if (!(CAPTURE_MEDIA_TYPES as readonly string[]).includes(mediaType)) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.byteLength || bytes.byteLength > MAX_CAPTURE_BYTES) return null;
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { mediaType, data: btoa(binary) };
  } catch {
    return null;
  }
}
