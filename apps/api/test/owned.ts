/**
 * Which of a seeded library's things stand in for a route's parameters (decision 760). The
 * isolation test calls every route with Alice's things as Bob; the load rig calls every read with
 * them as Alice herself (issue #438).
 */
import type { Operation } from "@library/schema/contract";
import type { Library } from "./isolation-seed";

/**
 * Which of Alice's things a route's parameters name, by the start of its path. A new route with a
 * parameter needs a line here, and Alice a thing of that kind in `seed`.
 */
export const OWNED: [
  prefix: string,
  params: Record<string, keyof Library | "literal" | "first">,
][] = [
  ["/items/{id}/assets/{name}", { id: "item", name: "literal" }],
  ["/collections/{id}/items/{itemId}", { id: "collection", itemId: "item" }],
  ["/webmcp/items/{id}", { id: "item" }],
  ["/webmcp/pages/{id}", { id: "page" }],
  ["/items/{id}", { id: "item" }],
  ["/invites/{id}", { id: "invite" }],
  ["/highlights/{id}", { id: "highlight" }],
  ["/notes/{id}", { id: "note" }],
  ["/collections/{id}", { id: "collection" }],
  ["/links/{id}", { id: "link" }],
  ["/topics/{id}", { id: "topic" }],
  ["/pages/{id}/revisions/{revision}", { id: "page", revision: "first" }],
  ["/pages/{id}", { id: "page" }],
  ["/comments/{id}", { id: "comment" }],
  ["/sources/{id}", { id: "source" }],
  ["/entries/{id}", { id: "entry" }],
  ["/activity/{id}", { id: "activity" }],
  ["/cards/{id}", { id: "card" }],
  ["/chat/{id}", { id: "chat" }],
  ["/acquisitions/{id}", { id: "acquisition" }],
  ["/memories/{id}", { id: "memory" }],
  ["/pitches/{id}", { id: "pitch" }],
  ["/drafts/{id}", { id: "draft" }],
  ["/push/devices/{id}", { id: "device" }],
  ["/membership/passkeys/{id}", { id: "passkey" }],
  ["/membership/extensions/{id}", { id: "extension" }],
  ["/membership/assistants/{id}", { id: "assistant" }],
];

/** The route's path with the library's things in it, or null when `OWNED` has no line for it. */
export function pathFor(o: Operation, library: Library): string | null {
  if (!o.path.includes("{")) return o.path;
  const owned = OWNED.find(([prefix]) => o.path.startsWith(prefix));
  if (!owned) return null;
  return o.path.replace(/\{(\w+)\}/g, (_all, name: string) => {
    const kind = owned[1][name];
    if (!kind) throw new Error(`${o.path}: OWNED has no "${name}"`);
    if (kind === "first") return "1";
    return kind === "literal" ? "picture.png" : library[kind];
  });
}
