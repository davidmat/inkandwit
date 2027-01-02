/** The calls of the API for its shelves, its Collections and what was deleted. */
import { unwrap } from "@library/api-client";
import {
  Collection,
  CollectionDetail,
  CollectionList,
  type CollectionUpdate,
  EmptiedDeleted,
  Item,
  ItemCollections,
  ItemList,
  type ItemOrder,
  type ItemType,
  type ItemUpdate,
  type ListedCollection,
  type Shelf,
  ShelfCounts,
  TopicList,
  UpNext,
} from "@library/schema";
import { type Core, json } from "./core";
import { readRows } from "./readable";

export interface LibraryApi {
  /** One shelf, every shelf (All, without `shelf`) or Deleted; newest save first unless `order` says oldest. */
  listItems(page?: {
    limit?: number;
    before?: string;
    shelf?: Shelf;
    type?: ItemType;
    collection?: string;
    order?: ItemOrder;
    view?: "deleted";
  }): Promise<{ items: Item[]; next: string | null }>;
  /** How many items each Library view holds. */
  shelves(): Promise<ShelfCounts>;
  /** The five highest-ranked Reading items, each with a reason. */
  upNext(): Promise<UpNext>;
  /** Mark as read, Archive, Keep as reference or Back to Reading. */
  moveToShelf(id: string, shelf: Shelf): Promise<Item>;
  /** Moves an item to Deleted, where it can be restored. */
  deleteItem(id: string): Promise<void>;
  /** Brings an item back from Deleted. */
  restoreItem(id: string): Promise<Item>;
  /** Deletes an item in Deleted for good. */
  deleteItemPermanently(id: string): Promise<void>;
  /** Deletes for good what was deleted up to `upTo`, as much as fits one request; answers what is left. */
  emptyDeleted(upTo: number): Promise<number>;
  updateItem(id: string, update: ItemUpdate): Promise<Item>;
  /** Collections, most recently used first; for an item, with up to three that fit it. */
  listCollections(
    forItem?: string,
  ): Promise<{ collections: ListedCollection[]; suggested?: string[] }>;
  createCollection(name: string): Promise<Collection>;
  getCollection(id: string): Promise<CollectionDetail>;
  updateCollection(id: string, update: CollectionUpdate): Promise<Collection>;
  deleteCollection(id: string): Promise<void>;
  /** Brings a removed Collection back with what was in it. */
  restoreCollection(id: string): Promise<Collection>;
  itemCollections(itemId: string): Promise<string[]>;
  setItemCollections(itemId: string, collectionIds: string[]): Promise<string[]>;
  removeFromCollection(collectionId: string, itemId: string): Promise<void>;
  addToCollection(collectionId: string, itemId: string): Promise<void>;
  topics(): Promise<TopicList>;
}

export const libraryApi = ({ client, id }: Core): LibraryApi => ({
  async listItems(page = {}) {
    return readRows(
      ItemList,
      "items",
      "listItems",
      await unwrap(client.GET("/items", { params: { query: page } })),
    );
  },
  async shelves() {
    return ShelfCounts.parse(await unwrap(client.GET("/shelves")));
  },
  async upNext() {
    return UpNext.parse(await unwrap(client.GET("/up-next")));
  },
  async moveToShelf(itemId, shelf) {
    return Item.parse(
      await unwrap(client.PUT("/items/{id}/shelf", { ...id(itemId), body: { shelf } })),
    );
  },
  async deleteItem(itemId) {
    await unwrap(client.DELETE("/items/{id}", id(itemId)));
  },
  async restoreItem(itemId) {
    return Item.parse(await unwrap(client.POST("/items/{id}/restore", id(itemId))));
  },
  async deleteItemPermanently(itemId) {
    await unwrap(
      client.DELETE("/items/{id}", {
        params: { path: { id: itemId }, query: { permanently: "true" } },
      }),
    );
  },
  async emptyDeleted(upTo) {
    return EmptiedDeleted.parse(await unwrap(client.POST("/deleted/empty", { body: { upTo } })))
      .left;
  },
  async updateItem(itemId, update) {
    return Item.parse(
      await unwrap(client.PATCH("/items/{id}", { ...id(itemId), body: json(update) })),
    );
  },
  async listCollections(forItem) {
    return CollectionList.parse(
      await unwrap(
        client.GET("/collections", { params: { query: forItem ? { for: forItem } : {} } }),
      ),
    );
  },
  async createCollection(name) {
    return Collection.parse(await unwrap(client.POST("/collections", { body: { name } })));
  },
  async getCollection(collectionId) {
    return CollectionDetail.parse(await unwrap(client.GET("/collections/{id}", id(collectionId))));
  },
  async updateCollection(collectionId, update) {
    return Collection.parse(
      await unwrap(client.PATCH("/collections/{id}", { ...id(collectionId), body: json(update) })),
    );
  },
  async deleteCollection(collectionId) {
    await unwrap(client.DELETE("/collections/{id}", id(collectionId)));
  },
  async restoreCollection(collectionId) {
    return Collection.parse(
      await unwrap(client.POST("/collections/{id}/restore", id(collectionId))),
    );
  },
  async itemCollections(itemId) {
    return ItemCollections.parse(await unwrap(client.GET("/items/{id}/collections", id(itemId))))
      .collectionIds;
  },
  async setItemCollections(itemId, collectionIds) {
    return ItemCollections.parse(
      await unwrap(
        client.PUT("/items/{id}/collections", { ...id(itemId), body: { collectionIds } }),
      ),
    ).collectionIds;
  },
  async removeFromCollection(collectionId, itemId) {
    await unwrap(
      client.DELETE("/collections/{id}/items/{itemId}", {
        params: { path: { id: collectionId, itemId } },
      }),
    );
  },
  async addToCollection(collectionId, itemId) {
    await unwrap(client.POST("/collections/{id}/items", { ...id(collectionId), body: { itemId } }));
  },
  async topics() {
    return TopicList.parse(await unwrap(client.GET("/topics")));
  },
});
