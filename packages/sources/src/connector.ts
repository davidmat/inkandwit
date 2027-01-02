/**
 * The source connector framework (docs/architecture.md, "Sources"; decision 55). A connector
 * implements three operations: `check` asks its source for what is there now, `map` turns one raw
 * result into the common entry format, and `cursor` reports what the next check starts from.
 * Feeds, the API, the scheduler and the web app only ever talk to this interface, so a new
 * kind of source is a new connector in this package and nothing else.
 */
import type { SourceField } from "@library/schema";

/** What a connector may use to reach the outside world. Tests replace it. */
export interface SourceIo {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** The time of the check, in milliseconds. */
  now: number;
}

/** A subscription as the connector sees it. */
export interface SourceState<Cursor> {
  /** Where the source lives, as `prepare` returned it (a feed's address). */
  address: string;
  settings: Readonly<Record<string, string>>;
  /** What the previous check reported; null before the first one. */
  cursor: Cursor | null;
  /** The owner's account-level settings for this kind of source (Membership); empty when none. */
  account?: Readonly<Record<string, string>>;
}

/** What a check found. */
export type Checked<Raw> =
  | {
      /** Nothing has changed since the cursor (a conditional request answered 304, say). */
      unchanged: true;
      /** As below: where the source was found when it moved for good. */
      address?: string;
    }
  | {
      unchanged: false;
      /** Everything the source holds now, newest or oldest first: duplicates are dropped by key. */
      raw: Raw[];
      /** The source's own name and site, when it gives them. */
      title: string | null;
      siteUrl: string | null;
      /** The source's icon, when it has one. */
      icon?: string | null;
      /**
       * Set when the check found the source somewhere else (a web page that names its feed, or a
       * permanent redirect); later checks use it.
       */
      address?: string;
      /** Connector-specific facts the cursor is made from (validators, a content hash). */
      marker: Readonly<Record<string, string>>;
    };

/** Whether an entry carries its whole piece, an opening, or nothing to read (decision 440). */
export type ContentKind = "full" | "excerpt" | "none";

/** A file an entry attaches. */
export interface EntryEnclosure {
  url: string;
  type: string | null;
  length: number | null;
  /** How long a recording plays, in seconds, when the source says. */
  duration?: number;
  /** A recording's finished transcript, when the source names one. */
  transcript?: string;
}

/** An address a connector recognised: the settings to subscribe with, and what it is called. */
export interface Recognised {
  settings: Record<string, string>;
  /** The source's name, or the page's when the page only names a source. */
  title: string | null;
  /** True when the address is the source itself; false when it is a page that names one. */
  self: boolean;
}

/** A source found from an address, read once, with what it holds now (decision 1010). */
export interface Discovered {
  /** The subscription form's values that subscribe to it. */
  settings: Record<string, string>;
  /** The source's own title. */
  title: string | null;
  /** What sort of source it is, in a word or two (a feed's format). */
  detail: string | null;
  /** Its newest entries, newest first. */
  latest: { title: string; publishedAt: number | null }[];
  /** True when the address given is the source itself. */
  self: boolean;
}

/** What a look for sources found, best first. */
export interface Discovery {
  found: Discovered[];
  /** Why the address itself could not be read, in a sentence for the owner; null when it could. */
  problem: string | null;
}

/** One incoming piece in the common entry format (docs/data-model.md, "Entry"). */
export interface EntryDraft {
  /** Stable identity within the source: the same piece always maps to the same key. */
  key: string;
  /** The address saved when the owner saves the entry. */
  url: string;
  title: string | null;
  author: string | null;
  publishedAt: number | null;
  /** Plain text, short. */
  summary: string | null;
  /** Plain text, the whole of what the source sent. */
  content: string | null;
  /**
   * The content as HTML, for the API to turn into blocks (decision 431). Never stored or sent to
   * a client as it is. Connectors that have no markup leave it out.
   */
  html?: string | null;
  /** When the source last changed the piece. */
  updatedAt?: number | null;
  /** Full, excerpt or none; connectors that leave it out are taken as full. */
  contentKind?: ContentKind;
  /** The lead image's address. */
  image?: string | null;
  enclosures?: EntryEnclosure[];
}

/** One subscription in a list the owner imports (decision 438). */
export interface ListedSource {
  /** The subscription form's values, as `prepare` takes them. */
  settings: Record<string, string>;
  /** The list's name for it. */
  title: string | null;
  /** The list's folder for it. */
  folder: string | null;
}

/** A subscription as written into an exported list. */
export interface ExportableSource {
  address: string;
  settings: Readonly<Record<string, string>>;
  title: string | null;
  siteUrl: string | null;
  folder: string | null;
}

/** A file a connector writes. */
export interface ListFile {
  body: string;
  mediaType: string;
  filename: string;
}

export interface Connector<Raw = unknown, Cursor = unknown> {
  /** Stored on every Source of this kind. Never change it once Sources exist. */
  kind: string;
  /** Shown to the owner. */
  label: string;
  description: string;
  /** The subscription form, rendered by clients from this description. */
  fields: SourceField[];
  /**
   * Settings that belong to the owner's account rather than one subscription, such as a
   * credential. Membership shows them as this connector's section (decision 147). Optional.
   */
  accountFields?: SourceField[];
  /**
   * Turns the form's values (already checked against `fields`) into the source's address and the
   * settings to keep. Throws a `SourceError` with a message for the owner when they are wrong.
   * Runs on the request path, so it must not reach the network.
   */
  prepare(settings: Readonly<Record<string, string>>): {
    address: string;
    settings: Record<string, string>;
  };
  /** Asks the source what it holds now. Throws a `SourceError` when it cannot be read. */
  check(source: SourceState<Cursor>, io: SourceIo): Promise<Checked<Raw>>;
  /** Maps one raw result to an entry, or null when it cannot be one (it has no address, say). */
  map(raw: Raw, source: SourceState<Cursor>): EntryDraft | null;
  /** The cursor the next check starts from. */
  cursor(previous: Cursor | null, checked: Checked<Raw>, entries: EntryDraft[]): Cursor;
  /**
   * What an address pasted into Add is to this kind of source (decision 851): the source itself,
   * a page that names one, or neither (null). Never throws: an address it cannot read is null.
   */
  recognise?(address: string, io: SourceIo): Promise<Recognised | null>;
  /**
   * The sources an address leads to (decision 1010), each one read, for the owner to choose from
   * before subscribing. Takes the form's values, already checked against `fields`. Never throws:
   * what cannot be read is left out. It ends soon after `io.fetch` starts to fail, so a caller
   * sets its deadline there and still gets what was found. Optional, with `finds`.
   */
  discover?(settings: Readonly<Record<string, string>>, io: SourceIo): Promise<Discovery>;
  /** What `discover` looks for, in the plural, for the form's button ("Find feeds"). */
  finds?: string;
  /**
   * How a page that leads to no source gets one made for it (decision 1012): what is made, in the
   * singular ("feed"), which address of the form is the page, and the form's values that subscribe
   * to what was made. Optional.
   */
  makes?: {
    what: string;
    page(settings: Readonly<Record<string, string>>): string;
    settings(address: string): Record<string, string>;
  };
  /**
   * Reads a list of subscriptions in this kind's own format (OPML for feeds). Throws a
   * `SourceError` when the file is not one. Optional.
   */
  importList?(text: string): ListedSource[];
  /** The list format's name and the file types it accepts; required with `importList`. */
  listFormat?: { name: string; accept: string };
  /** Writes the owner's subscriptions of this kind as a list. Optional. */
  exportList?(sources: ExportableSource[], at: number): ListFile;
}

/** A failure to show the owner: a wrong address, a source that is down, a page that is no feed. */
export class SourceError extends Error {
  constructor(
    message: string,
    /** False when checking again later cannot help (the source is gone). */
    readonly retry = true,
    /** How long the source asked to be left alone, in milliseconds. */
    readonly waitMs?: number,
  ) {
    super(message);
  }
}
