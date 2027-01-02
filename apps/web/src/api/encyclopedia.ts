/** The calls of the API for the Encyclopedia's pages and the comments on them. */
import { unwrap } from "@library/api-client";
import {
  type CreateComment,
  EncyclopediaIndex,
  Page,
  PageComment,
  PageKindList,
  PageList,
  type PageListQuery,
  PageVersion,
} from "@library/schema";
import { type Core, type Defined, json } from "./core";
import { readRows } from "./readable";

export interface EncyclopediaApi {
  /** An Encyclopedia page is on screen. */
  openedPage(id: string): Promise<void>;
  /** The Encyclopedia's home: pages by kind and Topic, and the latest changes. */
  encyclopedia(): Promise<EncyclopediaIndex>;
  pageKinds(): Promise<PageKindList>;
  pages(query?: PageListQuery): Promise<PageList>;
  page(id: string): Promise<Page>;
  /** What one kept revision of a page said, and what it changed. */
  pageVersion(pageId: string, revision: number): Promise<PageVersion>;
  /** Makes a page say again what that revision said, as a new revision. */
  restorePageVersion(pageId: string, revision: number): Promise<Page>;
  /** Comments on a passage or a whole page; the Librarian answers it. */
  commentOnPage(pageId: string, comment: CreateComment): Promise<PageComment>;
  /** Replies to a comment's thread, which reopens it. */
  replyToComment(commentId: string, body: string): Promise<PageComment>;
}

const at = (id: string, revision: number) => ({
  params: { path: { id, revision: String(revision) } },
});

export const encyclopediaApi = ({ client, id }: Core): EncyclopediaApi => ({
  async openedPage(pageId) {
    await unwrap(client.POST("/pages/{id}/opened", id(pageId)));
  },
  async encyclopedia() {
    return EncyclopediaIndex.parse(await unwrap(client.GET("/encyclopedia")));
  },
  async pageKinds() {
    return PageKindList.parse(await unwrap(client.GET("/page-kinds")));
  },
  async pages(query = {}) {
    const params = Object.fromEntries(
      Object.entries(query).filter(([, value]) => value !== undefined && value !== ""),
    ) as Defined<typeof query> & { limit?: number };
    return readRows(
      PageList,
      "pages",
      "pages",
      await unwrap(client.GET("/pages", { params: { query: params } })),
    );
  },
  async page(pageId) {
    return Page.parse(await unwrap(client.GET("/pages/{id}", id(pageId))));
  },
  async pageVersion(pageId, revision) {
    return PageVersion.parse(
      await unwrap(client.GET("/pages/{id}/revisions/{revision}", at(pageId, revision))),
    );
  },
  async restorePageVersion(pageId, revision) {
    return Page.parse(
      await unwrap(client.POST("/pages/{id}/revisions/{revision}/restore", at(pageId, revision))),
    );
  },
  async commentOnPage(pageId, comment) {
    return PageComment.parse(
      await unwrap(client.POST("/pages/{id}/comments", { ...id(pageId), body: json(comment) })),
    );
  },
  async replyToComment(commentId, body) {
    return PageComment.parse(
      await unwrap(client.POST("/comments/{id}/replies", { ...id(commentId), body: { body } })),
    );
  },
});
