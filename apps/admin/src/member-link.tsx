/** A member's name wherever the portal says it: a link to the account's own page (#752). */
import type { FC } from "hono/jsx";

export const memberPath = (id: string) => `/members/${encodeURIComponent(id)}`;

export const MemberLink: FC<{ id: string; name: string }> = ({ id, name }) => (
  <a href={memberPath(id)}>{name}</a>
);
