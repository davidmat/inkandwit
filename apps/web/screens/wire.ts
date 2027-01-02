/**
 * The demo API as an API: what each operation of the contract is called in the app's `Api`, and
 * what the app takes out of its answer. The browser tests serve it over HTTP
 * (`test/built-app.ts`), and `test/demo-contract.test.ts` holds every answer to the contract.
 */
import { CONTRACT } from "@library/schema/contract";
import type { Api } from "../src/api.ts";

/** Operations whose method on the `Api` has another name. */
export const ALIASES: Record<string, string> = {
  getLayout: "layout",
  getMedia: "media",
  getDraft: "draft",
  getEntry: "entry",
  getCard: "card",
  getFile: "file",
  getItemReport: "itemReport",
  endItemReport: "stopItemReport",
};

/** What the API answers where the `Api` hands the app only what is in it. */
const WRAPPED: Record<string, string> = {
  itemCollections: "collectionIds",
  setItemCollections: "collectionIds",
  reportItem: "report",
  announcement: "announcement",
  putAnnouncementAway: "announcement",
};

/** Each operation of the contract with its path as a pattern: `/items/{id}` matches `/items/a1`. */
export const ROUTES = CONTRACT.map((op) => ({
  op,
  pattern: new RegExp(`^${op.path.replace(/\{[^}]+\}/g, "([^/]+)")}$`),
}));

type Call = (...args: unknown[]) => Promise<unknown>;

/** What the API would answer an operation with, from the demo data; null where it has none. */
export function demoAnswer(api: Api, id: string): Call | null {
  const call = (api as unknown as Record<string, Call | undefined>)[ALIASES[id] ?? id];
  if (!call) return null;
  const inside = WRAPPED[id];
  return async (...args) => {
    const said = await call(...args);
    return inside ? { [inside]: said } : said;
  };
}
