/**
 * Where a form about an account was pressed, so that its answer comes back there: the list of
 * members, as it was narrowed and at the page it was on, or the account's own page. A list's
 * choices travel in the form's hidden fields under the names they have in the list's address.
 */
import {
  MEMBER_FILTERS,
  MEMBER_SORTS,
  type MemberFilter,
  type MemberSort,
  type MembersFind,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { memberPath } from "./member-link";
import { start } from "./route";

export interface ListPlace extends Required<MembersFind> {
  from: number;
}
export type Place = ListPlace | "account";

/** The place a list's address or a form's fields name. Anything else is the whole list. */
export function listPlace(fields: Record<string, string | undefined>): ListPlace {
  return {
    text: (fields.find ?? "").trim(),
    state: MEMBER_FILTERS.find((known) => known === fields.state) ?? ("everyone" as MemberFilter),
    sort: MEMBER_SORTS.find((known) => known === fields.sort) ?? ("joined" as MemberSort),
    from: start(fields.from),
  };
}
export const placeOf = (fields: Record<string, string | undefined>): Place =>
  fields.on === "account" ? "account" : listPlace(fields);

/** What of a list's place is not the whole list from its start, as the address says it. */
const said = (place: ListPlace): [string, string][] => [
  ...(place.text ? [["find", place.text] as [string, string]] : []),
  ...(place.state === "everyone" ? [] : [["state", place.state] as [string, string]]),
  ...(place.sort === "joined" ? [] : [["sort", place.sort] as [string, string]]),
  ...(place.from ? [["from", String(place.from)] as [string, string]] : []),
];

export function listHref(place: ListPlace, path = "/members"): string {
  const query = new URLSearchParams(said(place)).toString();
  return query ? `${path}?${query}` : path;
}
export const placeHref = (place: Place, id: string) =>
  place === "account" ? memberPath(id) : listHref(place);

export const PlaceFields: FC<{ place: Place }> = ({ place }) => (
  <>
    {(place === "account" ? [["on", "account"]] : said(place)).map(([name, value]) => (
      <input type="hidden" name={name} value={value} />
    ))}
  </>
);
