import {
  ALLOWANCE_MAX_EUR,
  type FairUse,
  type FairUseLevel,
  type PortalFairUse,
  STORAGE_MAX_GB,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { EUROS, size } from "./format";
import { MemberLink } from "./member-link";
import type { Typed } from "./route";

const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const GIGABYTES = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });

/** What an account's level means, in the words the page explains above the table. */
export const LEVEL: Record<FairUseLevel, string> = {
  normal: "Everything runs",
  reduced: "Its own initiatives wait",
  "essential-only": "Work on request waits",
  resting: "Everything that costs waits",
};

/** A page of the accounts: those held back alone or every one, from the one at `from` on. */
export function fairUseHref(held: boolean, from = 0): string {
  const query = [...(held ? ["held=1"] : []), ...(from ? [`from=${from}`] : [])].join("&");
  return query ? `/fair-use?${query}` : "/fair-use";
}

/**
 * What new settings would stop for everyone at once (#753), by the setting that does it. One that
 * is as it was stops nothing new.
 */
export function stops(now: PortalFairUse, next: FairUse): { setting: string; does: string }[] {
  const changed = (name: keyof FairUse) => next[name] !== now.settings[name];
  return [
    ...(changed("ceilingEur") && next.ceilingEur <= now.spentEur
      ? [
          {
            setting: "ceilingEur",
            does: `A ceiling of ${EUROS.format(next.ceilingEur)} is not above the ${EUROS.format(now.spentEur)} already spent this month. Every account is then held as at its whole allowance until the month turns: Chat, page writing, drafts and search by meaning wait.`,
          },
        ]
      : []),
    ...(changed("dailySaves") && next.dailySaves === 0
      ? [
          {
            setting: "dailySaves",
            does: "With 0 saves a day nobody can save anything new.",
          },
        ]
      : []),
    ...(changed("storageGb") && next.storageGb === 0
      ? [
          {
            setting: "storageGb",
            does: "With 0 gigabytes no account has room: uploads, files behind links and recordings are refused for everyone.",
          },
        ]
      : []),
  ];
}

/** The step before settings that stop something for everyone: what they do, and the button. */
export const SureFairUsePage: FC<{
  typed: Typed;
  warnings: { setting: string; does: string }[];
}> = ({ typed, warnings }) => (
  <>
    <header class="head">
      <div>
        <h1>Save these settings?</h1>
        <p class="lede">
          Nothing is saved yet. They would stop something for every member at once.
        </p>
      </div>
    </header>
    <div class="card">
      <ul>
        {warnings.map(({ does }) => (
          <li>{does}</li>
        ))}
      </ul>
      <form method="post" action="/fair-use">
        {SETTINGS.map((name) => (
          <input type="hidden" name={name} value={typed[name] ?? ""} />
        ))}
        {/* What was read here: should another setting stop something by then, it is asked again. */}
        <input type="hidden" name="sure" value={warnings.map((w) => w.setting).join(" ")} />
        <div class="actions">
          <button type="submit" class="danger">
            Save them
          </button>
          <a class="button" href="/fair-use#settings">
            Keep the settings as they are
          </a>
        </div>
      </form>
    </div>
  </>
);

const SETTINGS = [
  "newMemberAllowanceEur",
  "ceilingEur",
  "dailySaves",
  "dailyXPosts",
  "storageGb",
] as const;

/**
 * Fair use (decisions 767 and 840): what everyone spent this month against the ceiling, each
 * member's spend and allowance, and the settings. A member is shown none of it.
 */
export const FairUsePage: FC<{
  fairUse: PortalFairUse;
  /** Whether only the accounts something waits for are listed. */
  held?: boolean;
  error?: string;
  settingsError?: string;
  /** What was typed and refused: an allowance, or the settings. */
  typed?: { member: string; eur: string };
  typedSettings?: Typed;
}> = ({ fairUse, held = false, error, settingsError, typed, typedSettings }) => (
  <>
    <header class="head">
      <div>
        <h1>Fair use</h1>
        <p class="lede">
          What each member may use in a month, and what was used so far. A member is shown none of
          it: only that the Librarian is resting, when it is.
        </p>
      </div>
    </header>
    {fairUse.atCeiling ? (
      <section class="notice" aria-label="Wrong now">
        <ul>
          <li>
            The ceiling is reached: every account is held as at its whole allowance, until the month
            turns or you <a href="#settings">raise the ceiling</a>.
          </li>
        </ul>
      </section>
    ) : null}
    <p>
      <strong>
        {MONTH.format(fairUse.monthStart)}: {EUROS.format(fairUse.spentEur)} of{" "}
        {EUROS.format(fairUse.settings.ceilingEur)}
      </strong>{" "}
      spent by everyone together on model calls and posts read from X.
    </p>
    <p class="muted">
      Below 80% of its allowance an account runs everything. From 80% the Librarian's own
      initiatives wait: suggestions, discovery and insight cards. From 100% work on request waits
      too: Chat, page writing, drafts and search by meaning. From 200% so do the summaries and
      transcripts of new saves. Saving, reading and search by keyword always go on, and what waited
      is taken up when the month turns or when you raise the allowance.
    </p>
    <p class="muted">
      What an account keeps in files is measured once a day from the files themselves: saved copies,
      uploads, recordings and captures. Up to {GIGABYTES.format(fairUse.settings.storageGb)} GB an
      account keeps everything. From there a new file waits: an upload, a file behind a link, the
      recording a transcript is made from and a capture's picture are refused with one line that
      says the library has no room, and names no amount. Links still save, and deleting an item
      permanently makes room at once.
    </p>
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    <p class="row">
      <span>
        {fairUse.held === 1
          ? "Something waits for 1 account now."
          : `Something waits for ${fairUse.held || "no"} accounts now.`}
      </span>
      {held ? (
        <a class="alone" href="/fair-use">
          Show every account
        </a>
      ) : fairUse.held ? (
        <a class="alone" href="/fair-use?held=1">
          Show only those held back
        </a>
      ) : null}
    </p>
    <section class="table-wrap" aria-label="Fair use by member" tabindex={0}>
      <table class="stacked">
        <thead>
          <tr>
            <th scope="col">Member</th>
            <th scope="col" class="num">
              Spent this month
            </th>
            <th scope="col">Allowance a month, in euros</th>
            <th scope="col">Now</th>
            <th scope="col" class="num">
              Kept in files
            </th>
          </tr>
        </thead>
        <tbody>
          {fairUse.members.map((member) => (
            <tr id={`member-${member.id}`}>
              <td>
                <MemberLink id={member.id} name={member.name} />
              </td>
              <td class="num" data-label="Spent this month">
                {EUROS.format(member.spentEur)}
              </td>
              <td data-label="Allowance a month, in euros">
                <form
                  class="inline"
                  method="post"
                  action={`/fair-use/${encodeURIComponent(member.id)}/allowance`}
                >
                  <input
                    type="number"
                    name="eur"
                    min="0"
                    max={ALLOWANCE_MAX_EUR}
                    step="0.01"
                    value={typed?.member === member.id ? typed.eur : member.allowanceEur}
                    required
                    aria-label={`Allowance in euros: ${member.name}`}
                  />
                  {held ? <input type="hidden" name="held" value="1" /> : null}
                  {fairUse.from ? <input type="hidden" name="from" value={fairUse.from} /> : null}
                  <button type="submit" aria-label={`Set allowance: ${member.name}`}>
                    Set
                  </button>
                </form>
              </td>
              <td data-label="Now">
                {member.level === "normal" ? (
                  <span class="muted">{LEVEL.normal}</span>
                ) : (
                  <span class="chip">{LEVEL[member.level]}</span>
                )}
              </td>
              <td class="num" data-label="Kept in files">
                {member.storedBytes === null ? (
                  <span class="muted">Not measured yet</span>
                ) : (
                  size(member.storedBytes)
                )}
                {member.full ? (
                  <>
                    {" "}
                    <span class="chip">No room for more files</span>
                  </>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
    {fairUse.total > fairUse.members.length ? (
      <p class="pager row">
        <span class="muted">
          {fairUse.members.length
            ? `Accounts ${fairUse.from + 1} to ${fairUse.from + fairUse.members.length} of ${fairUse.total}, those held back first and then by the share of the allowance used.`
            : `No account from here on: there are ${fairUse.total}.`}
        </span>
        {fairUse.from ? <a href={fairUseHref(held)}>The first accounts</a> : null}
        {fairUse.from + fairUse.members.length < fairUse.total ? (
          <a href={fairUseHref(held, fairUse.from + fairUse.members.length)}>The next accounts</a>
        ) : null}
      </p>
    ) : null}
    <form method="post" action="/fair-use" id="settings">
      <fieldset>
        <legend>Settings</legend>
        <p class="muted">
          A new member starts with the allowance set here; changing it changes no account that
          exists. A day's limits turn at midnight, UTC. Past the day's saves a member is asked to
          save again tomorrow, and past the day's X posts their saves of X links wait for the next.
        </p>
        {settingsError ? (
          <p class="error" role="alert">
            {settingsError}
          </p>
        ) : null}
        <div class="row">
          <label>
            A new member's allowance, in euros a month
            <input
              type="number"
              name="newMemberAllowanceEur"
              min="0"
              max={ALLOWANCE_MAX_EUR}
              step="0.01"
              value={typedSettings?.newMemberAllowanceEur ?? fairUse.settings.newMemberAllowanceEur}
              required
            />
          </label>
          <label>
            Ceiling for everyone, in euros a month
            <input
              type="number"
              name="ceilingEur"
              min="0"
              max="100000"
              step="0.01"
              value={typedSettings?.ceilingEur ?? fairUse.settings.ceilingEur}
              required
            />
          </label>
          <label>
            Saves a member may make in a day
            <input
              type="number"
              name="dailySaves"
              min="0"
              max="100000"
              value={typedSettings?.dailySaves ?? fairUse.settings.dailySaves}
              required
            />
          </label>
          <label>
            X posts read for a member in a day
            <input
              type="number"
              name="dailyXPosts"
              min="0"
              max="100000"
              value={typedSettings?.dailyXPosts ?? fairUse.settings.dailyXPosts}
              required
            />
          </label>
          <label>
            What a member may keep in files, in gigabytes
            <input
              type="number"
              name="storageGb"
              min="0"
              max={STORAGE_MAX_GB}
              step="0.1"
              value={typedSettings?.storageGb ?? fairUse.settings.storageGb}
              required
            />
          </label>
          <button type="submit">Save settings</button>
        </div>
      </fieldset>
    </form>
  </>
);
