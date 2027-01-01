/**
 * What a person typed into a form that could not be taken (#741), shown back to be copied: after
 * a session that ended, or when what the form was about is gone. It is in this one answer and is
 * kept nowhere.
 */
import type { FC } from "hono/jsx";
import type { Typed } from "./route";

/** Every field of the portal's forms a person types into, by its name there. */
export const FIELD_WORDS: Record<string, string> = {
  answer: "Your answer",
  words: "Your words",
  email: "E-mail addresses",
  note: "Note to yourself",
  address: "The page's address",
  query: "The search",
  // A feed's recipe.
  title: "Name or title",
  entry: "Entry",
  link: "Link",
  "title-selector": "Title",
  date: "Date",
  summary: "Summary",
  // A model that is not on the list.
  name: "Model name",
  fallback: "Fallback model name",
  priceInput: "Price in",
  priceOutput: "Price out",
  dimensions: "Dimensions",
  minSimilarity: "Least similarity for a match",
  chunkBytes: "Bytes of audio per request",
  limit: "Results per search",
  // Settings.
  left: "Invitations left",
  memberCeiling: "Ceiling on members",
  newMemberInvites: "Invitations a new member starts with",
  eur: "Allowance, in euros",
  newMemberAllowanceEur: "A new member's allowance, in euros a month",
  ceilingEur: "Ceiling for everyone, in euros a month",
  dailySaves: "Saves a member may make in a day",
  dailyXPosts: "X posts read for a member in a day",
  storageGb: "What a member may keep in files, in gigabytes",
  ceiling: "Accounts made by sign-up, at most",
  aDay: "Messages with a link in 24 hours, at most",
  allowanceEur: "Monthly allowance such an account starts with, in euros",
  oldest: "Oldest version served",
};

/** Whether the form held anything a person typed. */
export const hasWritten = (typed: Typed) =>
  Object.keys(FIELD_WORDS).some((name) => typed[name]?.trim());

export const Written: FC<{ typed: Typed }> = ({ typed }) => (
  <>
    {Object.entries(FIELD_WORDS).map(([name, words]) =>
      typed[name]?.trim() ? (
        <label>
          {words}
          <textarea readonly rows={name === "answer" || typed[name].includes("\n") ? 8 : 1}>
            {typed[name]}
          </textarea>
        </label>
      ) : null,
    )}
  </>
);
