import { createFileRoute, useRouter } from "@tanstack/react-router";
import { api } from "../config";
import { ChatPage } from "../Librarian";

/** Words from the address, as they were written there: the router reads `1` as a number. */
const words = (value: unknown): string | undefined =>
  value === undefined || value === null
    ? undefined
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

export const Route = createFileRoute("/chat")({
  // `?card=<id>` opens Chat about a card (Discuss). `?ask=<words>` opens it with those words in
  // its field (Search's "ask the Librarian"): the owner finishes the question and sends it.
  validateSearch: (search: Record<string, unknown>): { card?: string; ask?: string } => {
    const ask = words(search.ask);
    return {
      ...(typeof search.card === "string" ? { card: search.card } : {}),
      ...(ask ? { ask } : {}),
    };
  },
  component: function Chat() {
    const { card, ask } = Route.useSearch();
    const router = useRouter();
    return (
      <ChatPage
        api={api}
        cardId={card}
        ask={ask}
        // Once the words are in the field the address lets go of them, so a reload after the
        // question was sent does not write it again.
        onAsk={() =>
          void router.navigate({
            href: card ? `/chat?card=${encodeURIComponent(card)}` : "/chat",
            replace: true,
          })
        }
      />
    );
  },
});
