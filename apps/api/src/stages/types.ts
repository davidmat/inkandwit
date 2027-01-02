/** What a stage is given. */

import type { Runner } from "@library/ai";
import type { Repair } from "@library/extractor/server";
import type { FollowLink } from "../captures";
import type { XApi } from "../integrations/x-api";
import type { Library } from "../library";
import type { Page, Unrendered } from "../page-fetch";

export interface StageDeps {
  /**
   * Fetches a page from the internet (only when the client sent no content). Text alone stands
   * for a page read at the address itself.
   */
  fetchPage: (url: string, unrendered?: Unrendered) => Promise<Page | string>;
  /** Fetches a file: a PDF, EPUB, audio or video address, captions, or a page's media. */
  fetchFile?: (url: string) => Promise<Response>;
  repair?: Repair;
  /** Reaches feed sources; tests serve saved fixtures instead. */
  fetchSource?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Sends model requests for a user; tests replace the gateway with recorded replies. */
  runner?: (userId: string) => Runner;
  /** Reads X posts through the official API (decision 666); null or missing reads X as a page. */
  xApi?: XApi | null;
  /** Follows a short address of X's once (decision 1901); tests answer it themselves. */
  followLink?: FollowLink;
  /** Asks Apple's podcast directory (decision 852); tests answer it with saved replies. */
  fetchDirectory?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Asks a post's own service for it (decision 1639); tests answer it. */
  fetchPosts?: (input: string, init?: RequestInit) => Promise<Response>;
}

/** The item a stage works on. */
export type Item = NonNullable<Awaited<ReturnType<Library["getItem"]>>>;
/** Whether a stage has its job to itself, or finds it running or done. */
export type Claim = Awaited<ReturnType<Library["claim"]>>;
