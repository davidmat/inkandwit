/** The calls of the API for the subscriptions and their entries. */
import { unwrap } from "@library/api-client";
import {
  type CheckSources,
  ConnectorList,
  Entry,
  EntryContent,
  EntryList,
  type EntryQuery,
  EntrySaved,
  FolderUpdated,
  type MarkAllRead,
  MarkedRead,
  Source,
  SourceDiscovery,
  SourceImport,
  SourceList,
  SourcesChecked,
  type SourceUpdate,
} from "@library/schema";
import { type Core, json } from "./core";
import { readRows } from "./readable";

export interface FeedsApi {
  /** The kinds of source Feeds can subscribe to, with their forms. */
  connectors(): Promise<ConnectorList>;
  sources(): Promise<SourceList>;
  subscribe(kind: string, settings: Record<string, string>): Promise<Source>;
  /** The sources an address leads to, to choose from before subscribing (decision 1010). */
  discoverSources(kind: string, settings: Record<string, string>): Promise<SourceDiscovery>;
  /** Makes a source of a page that leads to none, to look at before subscribing (decision 1012). */
  makeSource(kind: string, settings: Record<string, string>): Promise<SourceDiscovery>;
  unsubscribe(id: string): Promise<void>;
  /** Checks a source, a folder's sources or all of them now; answers which were asked for. */
  checkSources(scope: CheckSources): Promise<SourcesChecked>;
  entries(query?: Partial<EntryQuery>): Promise<EntryList>;
  /** Saves an entry as an item. */
  saveEntry(id: string): Promise<EntrySaved>;
  entry(id: string): Promise<Entry>;
  /** An entry's article as blocks: `auto` lets the source's content setting decide. */
  entryContent(id: string, origin?: "auto" | "feed" | "page"): Promise<EntryContent>;
  /** Marks an entry read or unread for the owner. */
  markEntryRead(id: string, read: boolean): Promise<Entry>;
  /** Marks a list's unread entries read, up to the newest one the list had loaded. */
  markAllRead(body: MarkAllRead): Promise<MarkedRead>;
  /** Marks the entries it names, 500 at most, read or unread. */
  markTheseRead(ids: string[], read: boolean): Promise<MarkedRead>;
  /** Renames a folder, or takes it apart where the name is null (decision 1689). */
  updateFolder(folder: string, name: string | null): Promise<FolderUpdated>;
  updateSource(id: string, update: SourceUpdate): Promise<Source>;
  /** Subscribes to every source in a connector's list file (OPML for feeds). */
  importSources(kind: string, file: File): Promise<SourceImport>;
  /** The subscriptions of one connector as its list file, to download. */
  exportSources(kind: string): Promise<{ blob: Blob; filename: string }>;
}

export const feedsApi = ({ client, id }: Core): FeedsApi => ({
  async connectors() {
    return ConnectorList.parse(await unwrap(client.GET("/connectors")));
  },
  async sources() {
    return SourceList.parse(await unwrap(client.GET("/sources")));
  },
  async subscribe(kind, settings) {
    return Source.parse(await unwrap(client.POST("/sources", { body: { kind, settings } })));
  },
  async discoverSources(kind, settings) {
    return SourceDiscovery.parse(
      await unwrap(client.POST("/sources/discover", { body: { kind, settings } })),
    );
  },
  async makeSource(kind, settings) {
    return SourceDiscovery.parse(
      await unwrap(client.POST("/sources/make", { body: { kind, settings } })),
    );
  },
  async unsubscribe(sourceId) {
    await unwrap(client.DELETE("/sources/{id}", id(sourceId)));
  },
  async checkSources(scope) {
    return SourcesChecked.parse(await unwrap(client.POST("/sources/check", { body: json(scope) })));
  },
  async entries(query = {}) {
    const params = Object.fromEntries(
      Object.entries(query).filter(([, value]) => value !== undefined && value !== ""),
    );
    return readRows(
      EntryList,
      "entries",
      "entries",
      await unwrap(client.GET("/entries", { params: { query: params } })),
    );
  },
  async saveEntry(entryId) {
    return EntrySaved.parse(await unwrap(client.POST("/entries/{id}/save", id(entryId))));
  },
  async entry(entryId) {
    return Entry.parse(await unwrap(client.GET("/entries/{id}", id(entryId))));
  },
  async entryContent(entryId, origin = "auto") {
    return EntryContent.parse(
      await unwrap(
        client.GET("/entries/{id}/content", {
          params: { path: { id: entryId }, query: { origin } },
        }),
      ),
    );
  },
  async markEntryRead(entryId, read) {
    return Entry.parse(
      await unwrap(client.POST("/entries/{id}/read", { ...id(entryId), body: { read } })),
    );
  },
  async markAllRead(body) {
    return MarkedRead.parse(await unwrap(client.POST("/entries/read", { body: json(body) })));
  },
  async markTheseRead(ids, read) {
    return MarkedRead.parse(
      await unwrap(client.POST("/entries/read", { body: json({ ids, read }) })),
    );
  },
  async updateFolder(folder, name) {
    return FolderUpdated.parse(
      await unwrap(client.POST("/sources/folder", { body: json({ folder, name }) })),
    );
  },
  async updateSource(sourceId, update) {
    return Source.parse(
      await unwrap(client.PATCH("/sources/{id}", { ...id(sourceId), body: json(update) })),
    );
  },
  async importSources(kind, file) {
    return SourceImport.parse(
      await unwrap(
        client.POST("/sources/import", {
          params: { query: { kind } },
          body: (await file.text()) as never,
          bodySerializer: (body) => body,
          headers: { "Content-Type": "text/x-opml" },
        }),
      ),
    );
  },
  async exportSources(kind) {
    const call = client.GET("/sources/export", {
      params: { query: { kind } },
      parseAs: "blob",
    });
    const { response } = await call;
    const blob = (await unwrap(call)) as unknown as Blob;
    const named = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "");
    return { blob, filename: named?.[1] ?? `${kind}-subscriptions` };
  },
});
