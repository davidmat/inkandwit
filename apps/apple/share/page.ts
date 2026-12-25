/**
 * What Safari runs in the page a member shares, before the share sheet opens: it hands over the
 * address and the page as Safari shows it. Built into `InkAndWitShare/Page.js` under the one name
 * Safari looks for, `ExtensionPreprocessingJS`.
 */
import { serialiseDocument } from "@library/extractor/serialise";

/** A share sheet may use some 120 MB in all, and holds the page several times over. */
const LIMIT = 5_000_000;

export function run(given: { completionFunction: (page: Record<string, string>) => void }): void {
  let html: string | null = null;
  try {
    html = serialiseDocument(document, null, LIMIT);
  } catch {
    // The address alone still saves it.
  }
  given.completionFunction({
    url: location.href,
    title: document.title,
    ...(html ? { html } : {}),
  });
}
