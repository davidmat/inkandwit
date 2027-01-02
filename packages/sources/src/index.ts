/**
 * Source connectors and the registry Feeds reads them from. Adding a kind of source is
 * adding its connector to `connectors` below; nothing outside this package names a connector.
 */
import type { ConnectorInfo } from "@library/schema";
import { isPublicHost } from "@library/schema/fetch";
import type { Connector, Recognised, SourceIo } from "./connector";
import { feedConnector } from "./feed/connector";

export * from "./connector";
export * from "./failures";
export { parseFeed } from "./feed/parse";
export { type Published, publishedArticle } from "./feed/published";
export { hashText } from "./text";

const connectors = new Map<string, Connector>([
  [feedConnector.kind, feedConnector as unknown as Connector],
]);

/** The connector of a kind, or undefined for a kind this build does not know. */
export function connectorFor(kind: string): Connector | undefined {
  return connectors.get(kind);
}

/** Every connector, as clients see it: what it is and its subscription form. */
export function connectorList(): ConnectorInfo[] {
  return [...connectors.values()].map(
    ({
      kind,
      label,
      description,
      fields,
      accountFields,
      importList,
      listFormat,
      discover,
      finds,
      makes,
    }) => ({
      kind,
      label,
      description,
      fields,
      ...(accountFields?.length ? { accountFields } : {}),
      ...(importList && listFormat ? { listFormat } : {}),
      ...(discover && finds ? { finds } : {}),
      ...(makes ? { makes: makes.what } : {}),
    }),
  );
}

/**
 * What an address pasted into Add is to Feeds (decision 851): the first connector that
 * recognises it, as the source itself or as a page that names one; null when none does.
 */
export async function recognise(
  address: string,
  io: SourceIo,
): Promise<(Recognised & { kind: string; label: string }) | null> {
  for (const connector of connectors.values()) {
    const found = await connector.recognise?.(address, io);
    if (found) return { ...found, kind: connector.kind, label: connector.label };
  }
  return null;
}

/**
 * Adds a connector at run time. Only tests use this, to prove that a connector defined in this
 * package works end to end without a change anywhere else.
 */
export function registerConnector<Raw, Cursor>(connector: Connector<Raw, Cursor>): () => void {
  connectors.set(connector.kind, connector as unknown as Connector);
  return () => connectors.delete(connector.kind);
}

/**
 * Checks the form's values against a connector's fields: required ones are present and URL
 * fields hold web addresses. Returns the trimmed values of known fields, or a message.
 */
export function readFields(
  connector: Connector,
  values: Readonly<Record<string, string>>,
): Record<string, string> | string {
  const settings: Record<string, string> = {};
  for (const field of connector.fields) {
    const value = (values[field.name] ?? "").trim();
    if (!value) {
      if (field.required) return `${field.label} is required`;
      continue;
    }
    if (field.type === "url" && !isWebAddress(withScheme(value)))
      return `${field.label} must be a web address`;
    settings[field.name] = field.type === "url" ? withScheme(value) : value;
  }
  return settings;
}

/** "example.com/feed" means https://example.com/feed, and so does "feed:" as browsers once wrote it. */
export function withScheme(given: string): string {
  const value = given.replace(/^feed:(?:\/\/)?/i, "");
  // A name and a port look like a scheme.
  if (/^[\w.-]+:\d{1,5}(?:[/?#]|$)/.test(value)) return `https://${value}`;
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
}

function isWebAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && isPublicHost(url.hostname);
  } catch {
    return false;
  }
}
