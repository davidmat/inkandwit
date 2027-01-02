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
  Me,
  Note,
  SaveResponse,
  type Shelf,
} from "@library/schema";
import { API_URL } from "./config";
import { Unreachable } from "./failures";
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
    const response = await fetch(request).catch(() => {
      throw new Unreachable();
    });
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
  /**
   * Ends the extension's session on the API, then forgets it here whatever the API answered: the
   * owner asked to be disconnected on this computer (#240). Answers whether the API ended it.
   */
  disconnect: async (): Promise<boolean> => {
    let ended = false;
    try {
      await unwrap(client.DELETE("/extension/sessions"));
      ended = true;
    } catch (error) {
      // A refusal is an answer: the session had already ended. Only no answer, a fault or a
      // limit leaves it in place on the API.
      if (error instanceof ApiError && error.status < 500 && error.status !== 429) ended = true;
    }
    await forgetSession();
    return ended;
  },
  /** The account the extension is connected to (#780). */
  me: async () => Me.parse(await unwrap(client.GET("/me"))),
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
  /** Moves an item to another shelf. The answer is the whole item, which nothing here needs. */
  move: async (itemId: string, shelf: Shelf): Promise<void> => {
    await unwrap(client.PUT("/items/{id}/shelf", { ...id(itemId), body: { shelf } }));
  },
  addNote: async (targetType: "item" | "highlight", targetId: string, body: string) =>
    Note.parse(await unwrap(client.POST("/notes", { body: { targetType, targetId, body } }))),
  editNote: async (noteId: string, body: string) =>
    Note.parse(await unwrap(client.PATCH("/notes/{id}", { ...id(noteId), body: { body } }))),
  /** The most a call may ask for (ChangesQuery), so that a long history takes few calls. */
  changes: async (cursor: number) =>
    ChangePage.parse(
      await unwrap(client.GET("/changes", { params: { query: { cursor, limit: 1000 } } })),
    ),
};

/** How long reading a page's image may take before the server is asked to fetch it instead. */
const IMAGE_TIMEOUT_MS = 15_000;

/**
 * Reads an image on a live page as the owner's browser sees it, for an image capture (#267). It
 * runs in the tab (an isolated world of the page), not in the service worker: there an image on
 * the page's own site is same-origin and goes with the owner's cookies, and a `blob:` or `data:`
 * image can be read at all, while the service worker has no host permission for any site
 * (decision 507). Not an API call, but kept here with the extension's other network access. Null
 * when it cannot be read or is not a capturable image; the server then fetches it by address.
 */
export async function pageImage(
  tabId: number,
  src: string,
): Promise<{ mediaType: string; data: string } | null> {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: readImageInPage,
      args: [src, MAX_CAPTURE_BYTES, [...CAPTURE_MEDIA_TYPES], IMAGE_TIMEOUT_MS],
    });
    const image = result?.result as { mediaType: string; data: string } | null | undefined;
    return image ?? null;
  } catch {
    return null;
  }
}

/**
 * Runs in the page (so it must not use anything outside itself): reads `src` with the owner's
 * cookies when it is on the page's own site, stops past `maxBytes` or `timeoutMs`, and returns
 * its bytes as base64 when its type is one a capture may be.
 */
export async function readImageInPage(
  src: string,
  maxBytes: number,
  mediaTypes: string[],
  timeoutMs: number,
): Promise<{ mediaType: string; data: string } | null> {
  let url: URL;
  try {
    url = new URL(src, location.href);
  } catch {
    return null;
  }
  if (!["http:", "https:", "blob:", "data:"].includes(url.protocol)) return null;
  const sameSite = url.protocol === "blob:" || url.origin === location.origin;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const response = await fetch(url.href, {
      credentials: sameSite ? "include" : "omit",
      signal: abort.signal,
    });
    if (!response.ok || !response.body) return null;
    const mediaType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
    if (!mediaTypes.includes(mediaType)) return null;
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    if (!size) return null;
    let binary = "";
    for (const chunk of chunks)
      for (let i = 0; i < chunk.length; i += 0x8000)
        binary += String.fromCharCode(...chunk.subarray(i, i + 0x8000));
    return { mediaType, data: btoa(binary) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
