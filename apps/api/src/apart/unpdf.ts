/** Stands in for `unpdf` in the bundle: the reader of PDF files is read with the first PDF. */
import { load } from "./load";

// The extractor alone depends on the package, so its types are not to be had here.
type Package = { getDocumentProxy: (...given: unknown[]) => Promise<unknown> };

export const getDocumentProxy: Package["getDocumentProxy"] = async (...given) =>
  (await load<Package>("unpdf")).getDocumentProxy(...given);
