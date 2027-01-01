/** The calls of the API for Chat, the Bulletin and the activity log. */
import { ApiError, unwrap } from "@library/api-client";
import {
  Activity,
  ActivityList,
  type ActivityQuery,
  Card,
  CardActed,
  CardList,
  CardsMarkedSeen,
  ChatHistory,
  ChatMessage,
  ChatSaved,
  ChatSent,
} from "@library/schema";
import type { Core } from "./core";
import { readRows } from "./readable";
import { serverSentEvents } from "./server-sent-events";

export interface LibrarianApi {
  /** What the Librarian did, newest first, each with its reason. */
  activity(before?: string, only?: Pick<ActivityQuery, "about" | "role">): Promise<ActivityList>;
  /** Undoes one action of the Librarian. */
  undo(id: string): Promise<Activity>;
  /** The Bulletin's board, or (`history`) the cards that left it. */
  bulletin(options?: { history?: boolean; before?: string }): Promise<CardList>;
  /** The board had these new cards on screen: they are seen, and counted as new no longer. */
  markCardsSeen(ids: string[]): Promise<CardsMarkedSeen>;
  /** Takes one of a card's actions (its `actions[].key`). */
  actOnCard(id: string, action: string): Promise<CardActed>;
  dismissCard(id: string): Promise<Card>;
  /** Chat with the Librarian: the last 7 days. */
  chat(): Promise<ChatHistory>;
  /** Says something to the Librarian, optionally about a card (Discuss). */
  sendChat(body: string, cardId?: string): Promise<ChatSent>;
  /**
   * Follows an answer as it is written (server-sent events), calling `onMessage` with each
   * version, and returns it once done or failed. Aborting `signal` closes the stream (#275).
   */
  followAnswer(
    id: string,
    onMessage: (message: ChatMessage) => void,
    signal?: AbortSignal,
  ): Promise<ChatMessage>;
  /** Saves an answer as an answer page in the Encyclopedia. */
  saveAnswer(id: string): Promise<ChatSaved>;
}

export const librarianApi = ({ client, id }: Core): LibrarianApi => ({
  async activity(before, only = {}) {
    const query: {
      before?: string;
      about?: NonNullable<ActivityQuery["about"]>;
      role?: NonNullable<ActivityQuery["role"]>;
    } = {};
    if (before) query.before = before;
    if (only.about) query.about = only.about;
    if (only.role) query.role = only.role;
    return ActivityList.parse(await unwrap(client.GET("/activity", { params: { query } })));
  },
  async undo(activityId) {
    return Activity.parse(await unwrap(client.POST("/activity/{id}/undo", id(activityId))));
  },
  async bulletin(options = {}) {
    const query: { history?: "true"; before?: string } = {};
    if (options.history) query.history = "true";
    if (options.before) query.before = options.before;
    return readRows(
      CardList,
      "cards",
      "bulletin",
      await unwrap(client.GET("/bulletin", { params: { query } })),
    );
  },
  async markCardsSeen(ids) {
    return CardsMarkedSeen.parse(await unwrap(client.POST("/cards/seen", { body: { ids } })));
  },
  async actOnCard(cardId, action) {
    return CardActed.parse(
      await unwrap(client.POST("/cards/{id}/act", { ...id(cardId), body: { action } })),
    );
  },
  async dismissCard(cardId) {
    return Card.parse(await unwrap(client.POST("/cards/{id}/dismiss", id(cardId))));
  },
  async chat() {
    return ChatHistory.parse(await unwrap(client.GET("/chat")));
  },
  async sendChat(body, cardId) {
    return ChatSent.parse(
      await unwrap(client.POST("/chat", { body: cardId ? { body, cardId } : { body } })),
    );
  },
  async followAnswer(messageId, onMessage, signal) {
    let latest: ChatMessage | null = null;
    try {
      const stream = (await unwrap(
        client.GET("/chat/{id}/stream", {
          ...id(messageId),
          parseAs: "stream",
          ...(signal ? { signal } : {}),
        }),
      )) as ReadableStream<Uint8Array> | null;
      if (stream) {
        for await (const data of serverSentEvents(stream, signal)) {
          if (data === "{}") continue;
          latest = ChatMessage.parse(JSON.parse(data));
          onMessage(latest);
        }
      }
    } catch {
      // The stream is a convenience: the answer is stored, so read it from the conversation.
    }
    // Left (the page closed): nothing more is read or shown.
    if (signal?.aborted) throw new DOMException("the answer is no longer followed", "AbortError");
    if (latest && (latest.status === "done" || latest.status === "failed")) return latest;
    const history = ChatHistory.parse(await unwrap(client.GET("/chat")));
    const stored = history.messages.find((m) => m.id === messageId);
    if (!stored) throw new ApiError(404, "the answer is gone");
    onMessage(stored);
    return stored;
  },
  async saveAnswer(messageId) {
    return ChatSaved.parse(await unwrap(client.POST("/chat/{id}/page", id(messageId))));
  },
});
