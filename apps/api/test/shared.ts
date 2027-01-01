/**
 * A stand-in for the shared work Worker (`SharedWorkApi`): what is kept in memory, and every call
 * made. The real one is tested in apps/shared. The API's test files share one runtime and many
 * save the same address with another page behind it, so a test has no shared work unless it asks
 * for it with `useSharedWork(new StandInShared())`, and takes it away again afterwards.
 */
import type { SharedFigures, SharedKind, SharedWorkApi } from "@library/schema";
import { SHARED_KINDS } from "@library/schema";
import { useSharedWork } from "../src/shared-work";

export class StandInShared implements SharedWorkApi {
  kept = new Map<string, { value: string; sources: Set<string> }>();
  gone = new Set<string>();
  calls: [name: string, kind: SharedKind | null, key: string][] = [];
  /** Set to make every call throw, as a Worker that is away does. */
  away = false;

  #call(name: string, kind: SharedKind | null, key: string) {
    this.calls.push([name, kind, key]);
    if (this.away) throw new Error("the shared work Worker is away");
  }
  async find(kind: SharedKind, key: string, source: string): Promise<string | null> {
    this.#call("find", kind, key);
    const entry = this.kept.get(`${kind}/${key}`);
    if (!entry || this.gone.has(source)) return null;
    entry.sources.add(source);
    return entry.value;
  }
  async keep(kind: SharedKind, key: string, source: string, value: string): Promise<boolean> {
    this.#call("keep", kind, key);
    if (this.gone.has(source)) return false;
    const place = `${kind}/${key}`;
    const entry = this.kept.get(place);
    if (entry && kind === "fetch") return false;
    if (entry) entry.sources.add(source);
    else this.kept.set(place, { value, sources: new Set([source]) });
    return true;
  }
  async drop(kind: SharedKind, key: string): Promise<void> {
    this.#call("drop", kind, key);
    this.kept.delete(`${kind}/${key}`);
  }
  async remove(source: string): Promise<number> {
    this.#call("remove", null, source);
    this.gone.add(source);
    let gone = 0;
    for (const [place, entry] of this.kept)
      if (entry.sources.has(source)) {
        this.kept.delete(place);
        gone++;
      }
    return gone;
  }
  async allow(source: string): Promise<void> {
    this.#call("allow", null, source);
    this.gone.delete(source);
  }
  async removeAll(sources: string[]): Promise<number> {
    this.#call("removeAll", null, sources.join());
    let gone = 0;
    for (const source of sources) gone += await this.remove(source);
    return gone;
  }
  async removed(source: string): Promise<boolean> {
    if (this.away) throw new Error("the shared work Worker is away");
    return this.gone.has(source);
  }
  async figures(): Promise<SharedFigures[]> {
    return SHARED_KINDS.map((kind) => {
      const entries = [...this.kept].filter(([place]) => place.startsWith(`${kind}/`));
      return {
        kind,
        entries: entries.length,
        bytes: entries.reduce((sum, [, { value }]) => sum + value.length, 0),
      };
    });
  }
}

useSharedWork(null);
