/**
 * The shared work Worker's internal API (`SharedWorkApi` in `@library/schema`): a named
 * entrypoint, reachable only through the API Worker's Service Binding. The API has decided that
 * the content is public (`mayBeShared`) before it calls; nothing about who asked comes here.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import type { SharedFigures, SharedKind, SharedWorkApi } from "@library/schema";
import { isSharedKey } from "@library/schema";
import {
  allowSource,
  drop,
  figures,
  find,
  isRemoved,
  keep,
  removeSource,
  removeSources,
} from "./store";

export class SharedWorkService extends WorkerEntrypoint<Env> implements SharedWorkApi {
  find(kind: SharedKind, key: string, source: string): Promise<string | null> {
    return find(this.env, kind, key, source, Date.now());
  }
  keep(kind: SharedKind, key: string, source: string, value: string): Promise<boolean> {
    return keep(this.env, kind, key, source, value, Date.now());
  }
  drop(kind: SharedKind, key: string): Promise<void> {
    return drop(this.env, kind, key);
  }
  remove(source: string): Promise<number> {
    return removeSource(this.env, source, Date.now());
  }
  removeAll(sources: string[]): Promise<number> {
    return removeSources(this.env, sources, Date.now());
  }
  allow(source: string): Promise<void> {
    return allowSource(this.env.DB, source);
  }
  async removed(source: string): Promise<boolean> {
    return isSharedKey(source) && (await isRemoved(this.env.DB, source));
  }
  figures(): Promise<SharedFigures[]> {
    return figures(this.env.DB);
  }
}
