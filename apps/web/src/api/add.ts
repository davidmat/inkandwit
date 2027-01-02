/** The calls of the API for Add and Search. */
import { unwrap } from "@library/api-client";
import { LinkChecks, SaveResponse, type SearchQuery, SearchResponse } from "@library/schema";
import { uploadTypeOf } from "../capture";
import type { Core, Defined } from "./core";

export interface AddApi {
  /** Uploads a PDF, an EPUB, or a Markdown or plain text file. */
  upload(file: File): Promise<SaveResponse>;
  save(url: string): Promise<SaveResponse>;
  search(query: SearchQuery): Promise<SearchResponse>;
  /** What each pasted link is, before Add saves it (decision 851). */
  checkLinks(urls: string[]): Promise<LinkChecks>;
}

export const addApi = ({ client, sendFile }: Core): AddApi => ({
  async upload(file) {
    const type = uploadTypeOf(file) ?? "application/octet-stream";
    return SaveResponse.parse(
      await unwrap(
        client.POST("/uploads", {
          params: { query: { name: file.name } },
          body: file as unknown as string,
          bodySerializer: (body) => body,
          headers: { "Content-Type": type },
          fetch: sendFile(file),
        }),
      ),
    );
  },
  async save(url) {
    return SaveResponse.parse(await unwrap(client.POST("/items", { body: { url } })));
  },
  async search(query) {
    const params = Object.fromEntries(
      Object.entries(query).filter(([, value]) => value !== undefined && value !== ""),
    ) as Defined<typeof query> & { limit?: number };
    return SearchResponse.parse(await unwrap(client.GET("/search", { params: { query: params } })));
  },
  async checkLinks(urls) {
    return LinkChecks.parse(await unwrap(client.POST("/links/check", { body: { urls } })));
  },
});
