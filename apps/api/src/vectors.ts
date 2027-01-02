/**
 * Vectors in Vectorize (docs/architecture.md, "Search": vector entries are namespaced per user).
 * Each vector's ID is `<kind>:<id>` so one index holds items, highlights, notes and pages. The
 * passages of long texts are beside them in a namespace of their own (`passages.ts`).
 */

/** `concept_page` names vectors written before milestone 12; they are pages now. */
export type VectorKind = "item" | "highlight" | "note" | "page" | "concept_page";

/**
 * The tables whose rows have a vector, named `<kind>:<row id>`. A page's vector may still carry
 * the name from before milestone 12, so both names go when a page does.
 */
export const VECTOR_KINDS = {
  notes: ["note"],
  highlights: ["highlight"],
  concept_pages: ["concept_page", "page"],
  pages: ["page", "concept_page"],
  items: ["item"],
} as const satisfies Record<string, readonly VectorKind[]>;

export function vectorId(kind: VectorKind, id: string): string {
  return `${kind}:${id}`;
}

export function parseVectorId(vectorId: string): { kind: VectorKind; id: string } | null {
  const colon = vectorId.indexOf(":");
  if (colon < 1) return null;
  const kind = vectorId.slice(0, colon) as VectorKind;
  if (!["item", "highlight", "note", "page", "concept_page"].includes(kind)) return null;
  return { kind, id: vectorId.slice(colon + 1) };
}

export async function upsertVector(
  index: VectorizeIndex,
  userId: string,
  kind: VectorKind,
  id: string,
  values: number[],
  metadata: Record<string, string> = {},
): Promise<void> {
  await index.upsert([
    { id: vectorId(kind, id), values, namespace: userId, metadata: { kind, ...metadata } },
  ]);
}

export async function deleteVectors(
  index: VectorizeIndex,
  ids: { kind: VectorKind; id: string }[],
): Promise<void> {
  if (ids.length) await index.deleteByIds(ids.map((v) => vectorId(v.kind, v.id)));
}

/** The nearest vectors in the user's namespace, best first. */
export async function queryVectors(
  index: VectorizeIndex,
  userId: string,
  values: number[],
  topK: number,
): Promise<{ kind: VectorKind; id: string; score: number }[]> {
  const { matches } = await index.query(values, { topK, namespace: userId });
  return matches.flatMap((match) => {
    const parsed = parseVectorId(match.id);
    return parsed ? [{ ...parsed, score: match.score }] : [];
  });
}

/**
 * The pages nearest in meaning to an item, best first: with the vector the item already has, so no
 * model is asked. None while it has no vector yet.
 */
export async function pagesNear(
  index: VectorizeIndex,
  userId: string,
  itemId: string,
  minSimilarity: number,
): Promise<string[]> {
  const [vector] = await index.getByIds([vectorId("item", itemId)]);
  // A member's vectors are their namespace: an id is never enough to read one.
  if (!vector || (vector.namespace ?? "") !== userId) return [];
  const near = await queryVectors(index, userId, [...vector.values], 100);
  return near
    .filter((m) => (m.kind === "page" || m.kind === "concept_page") && m.score >= minSimilarity)
    .map((m) => m.id);
}

/** The text a page is embedded from: its title, summary and the start of its body, without marks. */
export function pageEmbeddingText(page: { title: string; summary: string; body: string }): string {
  return `${page.title}\n${page.summary}\n${page.body.replace(/\[(?:item|highlight|note):[A-Za-z0-9-]+\]/g, "").slice(0, 4_000)}`;
}
