/** What became of several addresses that were invited together (#756, #757). */
import type { InvitedAddress } from "@library/schema";
import type { FC } from "hono/jsx";

const OUTCOME: Record<InvitedAddress["outcome"], string> = {
  sent: "Sent",
  link: "The message could not be sent. Pass this link on yourself: it is shown this once and works once.",
  known: "Not invited: it already has an account or an open invite.",
  full: "Not invited: the ceiling on members was reached.",
  wrong: "Not invited: this is not an e-mail address.",
};

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const InvitedList: FC<{ invited: InvitedAddress[]; gone?: number }> = ({
  invited,
  gone = 0,
}) => {
  const made = invited.filter(({ outcome }) => outcome === "sent" || outcome === "link").length;
  const others = invited.length - made;
  return (
    <div class="notice" role="status">
      <p>
        <strong>
          {counted(made, "invite was made", "invites were made")}
          {others ? `, and ${counted(others, "address was not invited", "were not")}` : ""}.
        </strong>
        {gone
          ? ` ${counted(gone, "request was gone already", "requests were gone already")}.`
          : null}
      </p>
      <ul class="outcomes">
        {invited.map(({ address, outcome, link }) => (
          <li>
            <strong>{address}</strong>: {OUTCOME[outcome]}
            {link ? <span class="link-once">{link}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
};
