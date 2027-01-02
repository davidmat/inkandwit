/**
 * Membership: the owner's card, their settings for the Librarian and the Publicist with the notes
 * to each, connectors' account-level settings, what the Librarian knows about the owner, the
 * learned interest profile with the owner's corrections, the Librarian's runs, invitations, the
 * account and this device. The page shows one part at a time (decision 826, `PARTS`).
 * The Librarian loads the settings, notes and profile on every run, except what it knows about the
 * owner, which only Chat and comment runs answering the owner load.
 */
import { locale } from "@library/i18n";
import {
  CONNECTOR_FIELD_MAX,
  FORMAT_LABEL,
  type Interest,
  type InterestKind,
  LIBRARIAN_NOTES_MAX,
  type LibrarianRunList,
  type Membership,
  type MembershipSettings,
  type MembershipSettingsUpdate,
  type MembershipUpdate,
  OWNER_MEMORY_MIN,
  type OwnerMemory,
  type OwnerMemoryKind,
  type OwnerMemoryUpdate,
  type PitchFormat,
  PUBLICIST_NOTES_MAX,
  type PublicistSettings,
  SETTINGS_LINE_MAX,
  SETTINGS_LINES_MAX,
} from "@library/schema";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { EmailSection } from "./AccountEmail";
import { AppearanceSetting } from "./Appearance";
import type { Api } from "./api";
import { type Autosave, useAutosave } from "./autosave";
import { DataRequestsSection } from "./DataRequests";
import { DeleteAccountSection } from "./DeleteAccount";
import { Icon } from "./Icon";
import { InvitationsSection } from "./Invitations";
import { setShortcuts, useShortcuts } from "./keys";
import { LanguageSetting } from "./Language";
import { Failure, Loading, PageHeader } from "./Layout";
import { MembershipCardSection } from "./MembershipCard";
import { ReadingSetting } from "./Reading";
import { READER_SHORTCUTS } from "./reader-keys";
import { restingLine } from "./rest";
import { ConnectionsSection } from "./Setup";
import { SignInWaysSection } from "./SignInWays";
import { TermsLine } from "./Terms";
import { ThisDeviceSection } from "./ThisDevice";
import { usePageTitle } from "./title";
import { NO_HOVER, useMedia } from "./use-media";
import { isoDay, Time } from "./when";
import { DownloadSection } from "./YourData";

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * Why a list of one thing per line cannot be saved as it stands, or null. The line is counted as
 * the member sees it, with the empty ones, so they find it (#939).
 */
function listRefused(text: string): string | null {
  const long = text.split("\n").findIndex((line) => line.trim().length > SETTINGS_LINE_MAX);
  if (long >= 0)
    return `Line ${long + 1} is longer than ${SETTINGS_LINE_MAX} characters. Shorten it, or put what you want in your Notes to the Librarian.`;
  const count = lines(text).length;
  return count > SETTINGS_LINES_MAX
    ? `At most ${SETTINGS_LINES_MAX} lines, and there are ${count}.`
    : null;
}

const RUN_LABEL: Record<string, string> = {
  compile: "Pages written",
  // The Encyclopedia says "tidied up" of the same work (#384).
  upkeep: "Pages tidied",
  comment: "Comment answered",
  chat: "Chat answer",
  insights: "Insights",
  periodicals: "Feeds read",
  discover: "Discovery",
  references: "References followed",
  pitches: "Pitches",
  grounding: "Pitch check",
  draft: "Draft",
};

/** A memory's day, as written in the list ("Jan 20, 2027"); stored as an ISO day. */
const memoryDay = (day: string) => isoDay(day) ?? day;

/**
 * A memory as the owner reads it: the Librarian writes "the owner" for "I" (decision 325), and the
 * list speaks to the owner where it is safe (decision 510): a memory that opens with "The owner
 * is", "was" or "has", and the possessive anywhere. Any other "the owner" stays, rather than risk a
 * wrong word ("the owner lives", "told the owner is late").
 */
export function spoken(body: string): string {
  return body
    .replace(/^The owner (is|was|has)\b/, (_, verb: string) =>
      verb === "is" ? "You are" : verb === "was" ? "You were" : "You have",
    )
    .replace(/\b(T|t)he owner's\b/g, (_, t: string) => (t === "T" ? "Your" : "your"));
}

const percent = (n: number | null) =>
  n === null ? "–" : n.toLocaleString(locale(), { style: "percent", maximumFractionDigits: 0 });

/**
 * How well the pages the Librarian's runs wrote rest on the library (decision 322): the last 30
 * days in sum, then the latest runs. What a run cost is the admin's to see, in the portal, and no
 * amount is shown here (decision 840).
 */
function LibrarianRunsSection({ api }: { api: Api }) {
  const [list, setList] = useState<LibrarianRunList | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.librarianRuns().then(setList, (e: unknown) => setError((e as Error).message));
  }, [api]);
  const sum = list?.last30Days;
  return (
    <section
      aria-labelledby="librarian-runs"
      id="librarian-runs-section"
      className="settings-section"
    >
      <h2 id="librarian-runs">The Librarian's runs</h2>
      <p className="muted">
        What each run did, and how much of what it wrote is found in the sources it cites.
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {/* With no run yet there is nothing to sum: "0 Runs" stood over "No runs yet." */}
      {sum && sum.runs > 0 ? (
        <>
          <p className="run-figures-caption" id="librarian-runs-30">
            The last 30 days
          </p>
          <dl className="run-figures" aria-labelledby="librarian-runs-30">
            <div>
              <dt>Runs</dt>
              <dd>{sum.runs}</dd>
            </div>
            {sum.support !== null ? (
              <div>
                <dt>
                  Supported by its sources
                  {sum.unsupported
                    ? `, ${sum.unsupported} sentence${sum.unsupported === 1 ? "" : "s"} to check`
                    : ""}
                </dt>
                <dd>{percent(sum.support)}</dd>
              </div>
            ) : null}
          </dl>
        </>
      ) : null}
      {list?.runs.length === 0 ? <p className="muted">No runs yet.</p> : null}
      {list && list.runs.length > 0 ? (
        <ul className="run-rows" aria-label="Latest runs">
          {list.runs.slice(0, 10).map((r) => {
            const details = [
              r.revisions ? `${r.revisions} revision${r.revisions === 1 ? "" : "s"}` : null,
              r.support !== null ? `${percent(r.support)} supported` : null,
              r.churn !== null ? `${percent(r.churn)} rewritten` : null,
            ].filter(Boolean);
            return (
              <li key={r.id} className="run-row">
                <span className="card-kind">{RUN_LABEL[r.kind] ?? r.kind}</span>
                <span className="run-when">
                  <Time at={r.finishedAt} />
                  {r.status !== "done" ? (
                    <span className="chip">{r.status === "failed" ? "Failed" : r.status}</span>
                  ) : null}
                  {details.length ? <small className="muted">{details.join(" · ")}</small> : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

const MEMORY_LABEL: Record<OwnerMemoryKind, string> = {
  fact: "Fact",
  event: "Event",
  task: "Task",
};

/** What the add row's empty field asks for, by the kind chosen beside it. */
const MEMORY_ASK: Record<OwnerMemoryKind, string> = {
  fact: "About you",
  event: "Coming up",
  task: "To do",
};

/**
 * Whether a memory's words are too few, which the browser then says beside their field. Its own
 * `minLength` says it while they are typed, and not for spaces around them.
 */
function tooShort(event: FormEvent, words: string): boolean {
  if (words.trim().length >= OWNER_MEMORY_MIN) return false;
  const field = (event.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>(
    "input[minlength]",
  );
  field?.setCustomValidity(`Write at least ${OWNER_MEMORY_MIN} characters.`);
  field?.reportValidity();
  return true;
}

/**
 * What the Librarian knows about the owner (decision 325): kept from their words in Chat or a
 * comment, or written here. Current ones first; done tasks and replaced facts after, until deleted.
 */
function OwnerMemorySection({ api }: { api: Api }) {
  const [memories, setMemories] = useState<OwnerMemory[] | null>(null);
  const [kind, setKind] = useState<OwnerMemoryKind>("fact");
  const [body, setBody] = useState("");
  const [onDate, setOnDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; body: string; onDate: string } | null>(null);
  // The memory whose Forget is being asked about: its words are gone for good once forgotten.
  const [asking, setAsking] = useState<string | null>(null);
  // The keyboard follows: into the corrected wording or to "Keep it", and back to what opened it.
  const list = useRef<HTMLUListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const was = useRef<string | null>(null);
  const correcting = editing?.id ?? null;
  useEffect(() => {
    const focus = (id: string, what: string) => {
      const row = list.current?.querySelector(`[data-memory="${CSS.escape(id)}"]`);
      row?.querySelector<HTMLElement>(`[data-focus="${what}"]`)?.focus();
    };
    if (correcting) focus(correcting, "wording");
    else if (asking) focus(asking, "keep");
    else if (was.current) {
      const [what = "", ...id] = was.current.split(":");
      // Nothing is taken from wherever the member went meanwhile.
      if (document.activeElement === document.body) focus(id.join(":"), what);
    }
    was.current = correcting ? `correct:${correcting}` : asking ? `forget:${asking}` : null;
  }, [correcting, asking]);
  const load = useCallback(async () => setMemories((await api.memories()).memories), [api]);
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);
  /** Makes a change and reloads; false when it failed (the error is shown), so a form keeps what was typed (#274). */
  async function act(change: () => Promise<unknown>): Promise<boolean> {
    try {
      setError(null);
      await change();
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
    await load().catch((e: Error) => setError(e.message));
    return true;
  }
  async function correct(event: FormEvent, m: OwnerMemory) {
    event.preventDefault();
    if (!editing || tooShort(event, editing.body)) return;
    const change: OwnerMemoryUpdate = {};
    if (editing.body.trim() !== m.body) change.body = editing.body.trim();
    if (m.kind !== "fact" && (editing.onDate || null) !== m.onDate)
      change.onDate = editing.onDate || null;
    if (Object.keys(change).length > 0 && !(await act(() => api.updateMemory(m.id, change))))
      return;
    setEditing(null);
  }
  async function add(event: FormEvent) {
    event.preventDefault();
    if (tooShort(event, body)) return;
    const added = await act(() =>
      api.addMemory({ kind, body: body.trim(), onDate: kind === "fact" ? null : onDate || null }),
    );
    if (!added) return;
    setBody("");
    setOnDate("");
  }
  async function forget(id: string) {
    if (!(await act(() => api.deleteMemory(id)))) return;
    setAsking(null);
    // Its row is gone, so the keyboard goes on from the list's name.
    heading.current?.focus();
  }
  const today = new Date().toISOString().slice(0, 10);
  const when = (m: OwnerMemory) =>
    m.onDate
      ? m.kind === "task"
        ? m.state === "current" && m.onDate < today
          ? `Overdue since ${memoryDay(m.onDate)}`
          : `Due ${memoryDay(m.onDate)}`
        : memoryDay(m.onDate)
      : null;
  const status = (m: OwnerMemory) =>
    m.state === "done" ? "Done" : m.state === "superseded" ? "Replaced" : null;
  return (
    <section aria-labelledby="owner-memory" id="owner-memory-section" className="settings-section">
      <h2 id="owner-memory" ref={heading} tabIndex={-1}>
        What the Librarian knows about you
      </h2>
      <p className="muted">
        Facts, events and tasks you mentioned in Chat or a comment, or wrote here. The Librarian
        reads the current ones when it answers you in Chat or a comment. Standing instructions
        belong in your <a href={partHref("librarian")}>Notes to the Librarian</a>.
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {memories?.length === 0 ? <p className="muted">Nothing kept yet.</p> : null}
      {memories && memories.length > 0 ? (
        <ul className="memory-rows" ref={list}>
          {memories.map((m) => {
            const meta = [status(m), when(m), m.quote ? `You said “${m.quote}”` : null].filter(
              Boolean,
            );
            return (
              <li
                key={m.id}
                data-memory={m.id}
                aria-label={`${MEMORY_LABEL[m.kind]}: ${spoken(m.body)}`}
                className={m.state === "current" ? "memory-row" : "memory-row past"}
              >
                <span className="card-kind">{MEMORY_LABEL[m.kind]}</span>
                {editing?.id === m.id ? (
                  <form
                    className="inline-form settings-add memory-edit"
                    aria-label={`Correct: ${spoken(m.body)}`}
                    onSubmit={(e) => void correct(e, m)}
                  >
                    <input
                      aria-label="Corrected wording"
                      data-focus="wording"
                      required
                      minLength={OWNER_MEMORY_MIN}
                      value={editing.body}
                      maxLength={500}
                      onChange={(e) => {
                        e.target.setCustomValidity("");
                        setEditing({ ...editing, body: e.target.value });
                      }}
                    />
                    {m.kind !== "fact" ? (
                      <input
                        type="date"
                        aria-label={m.kind === "task" ? "Corrected due date" : "Corrected date"}
                        value={editing.onDate}
                        onChange={(e) => setEditing({ ...editing, onDate: e.target.value })}
                      />
                    ) : null}
                    <button type="submit" className="small">
                      Save
                    </button>
                    <button type="button" className="quiet-action" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <span className="memory-text">
                    {spoken(m.body)}
                    {meta.length ? <small>{meta.join(" · ")}</small> : null}
                  </span>
                )}
                {editing?.id === m.id ? null : asking === m.id ? (
                  <span className="memory-ask">
                    <span>Forget it? It cannot be brought back.</span>
                    <button
                      type="button"
                      className="small danger"
                      aria-label={`Forget for good: ${spoken(m.body)}`}
                      onClick={() => void forget(m.id)}
                    >
                      Forget
                    </button>
                    <button
                      type="button"
                      className="small"
                      data-focus="keep"
                      onClick={() => setAsking(null)}
                    >
                      Keep it
                    </button>
                  </span>
                ) : (
                  <span className="memory-actions">
                    {m.kind === "task" && m.state !== "superseded" ? (
                      <button
                        type="button"
                        className="quiet-action"
                        aria-label={`${m.state === "done" ? "Not done" : "Done"}: ${spoken(m.body)}`}
                        onClick={() =>
                          void act(() =>
                            api.updateMemory(m.id, {
                              state: m.state === "done" ? "current" : "done",
                            }),
                          )
                        }
                      >
                        {m.state === "done" ? "Not done" : "Done"}
                      </button>
                    ) : null}
                    {m.state !== "superseded" ? (
                      <button
                        type="button"
                        className="quiet-action"
                        data-focus="correct"
                        aria-label={`Correct: ${spoken(m.body)}`}
                        onClick={() => {
                          setAsking(null);
                          setEditing({ id: m.id, body: m.body, onDate: m.onDate ?? "" });
                        }}
                      >
                        Correct
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="quiet-action"
                      aria-label={`Forget: ${spoken(m.body)}`}
                      data-focus="forget"
                      onClick={() => {
                        setEditing(null);
                        setAsking(m.id);
                      }}
                    >
                      Forget
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <form
        onSubmit={(e) => void add(e)}
        className="inline-form settings-add"
        aria-label="Tell the Librarian"
      >
        <select
          aria-label="Kind of memory"
          value={kind}
          onChange={(e) => setKind(e.target.value as OwnerMemoryKind)}
        >
          {(Object.keys(MEMORY_LABEL) as OwnerMemoryKind[]).map((k) => (
            <option key={k} value={k}>
              {MEMORY_LABEL[k]}
            </option>
          ))}
        </select>
        <input
          aria-label="What the Librarian should know"
          placeholder={MEMORY_ASK[kind]}
          required
          minLength={OWNER_MEMORY_MIN}
          value={body}
          maxLength={500}
          onChange={(e) => {
            e.target.setCustomValidity("");
            setBody(e.target.value);
          }}
        />
        {kind !== "fact" ? (
          <input
            type="date"
            aria-label={kind === "task" ? "Due" : "Date"}
            value={onDate}
            onChange={(e) => setOnDate(e.target.value)}
          />
        ) : null}
        <button type="submit">Add</button>
      </form>
    </section>
  );
}

const KIND_LABEL: Record<InterestKind, string> = { topic: "Topic", author: "Author", site: "Site" };

/** What the add row's empty field asks for, by the kind chosen beside it. */
const INTEREST_ASK: Record<InterestKind, string> = {
  topic: "A topic",
  author: "An author's name",
  site: "A site's address",
};

/** How many interests the profile shows before "Show all": the strongest, either way. */
export const INTERESTS_SHOWN = 10;

/** What the five steps of an interest's bar say, from the least wanted to the most. */
const LEVELS = ["Much less", "Less", "Neither more nor less", "More", "Much more"];

/**
 * An interest's weight (-1 to 1) as one of five steps, 1 for much less and 5 for much more. The
 * strength is rounded, not the weight, so as much less of one thing reads as far from the middle
 * as as much more of another: `Math.round` alone takes a half upward on both sides.
 */
export function interestLevel(weight: number): number {
  const steps = Math.sign(weight) * Math.round(Math.abs(weight) * 2);
  return Math.max(1, Math.min(5, steps + 3));
}

/** How much of something the Librarian brings, as a bar of five steps in place of a score. */
function InterestBar({ weight }: { weight: number }) {
  const level = interestLevel(weight);
  return (
    <span className="interest-bar" role="img" aria-label={`${LEVELS[level - 1]} of this`}>
      {LEVELS.map((name, i) => (
        <span key={name} className={i < level ? "on" : undefined} />
      ))}
    </span>
  );
}

function InterestProfileSection({ api }: { api: Api }) {
  const [interests, setInterests] = useState<Interest[] | null>(null);
  const [all, setAll] = useState(false);
  const [kind, setKind] = useState<InterestKind>("topic");
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => setInterests((await api.interests()).interests), [api]);
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);
  /** False when the correction failed (the error is shown), so the field keeps its name (#274). */
  async function correct(k: InterestKind, name: string, correction: number | null) {
    try {
      setError(null);
      await api.correctInterest(k, name, correction);
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
    await load().catch((e: Error) => setError(e.message));
    return true;
  }
  async function add(event: FormEvent, correction: number) {
    event.preventDefault();
    if (!key.trim()) return;
    if (await correct(kind, key.trim(), correction)) setKey("");
  }
  // The API lists the strongest first, wanted or not.
  const shown = all ? interests : interests?.slice(0, INTERESTS_SHOWN);
  return (
    <section
      aria-labelledby="interest-profile"
      id="interest-profile-section"
      className="settings-section"
    >
      <h2 id="interest-profile">Interest profile</h2>
      <p className="muted">
        Learned from what you save, read, highlight, accept, decline and dismiss. Your corrections
        win over what was learned: choose one to set it, and once more to go back to what was
        learned.
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {interests?.length === 0 ? <p className="muted">Nothing learned yet.</p> : null}
      {interests && shown && shown.length > 0 ? (
        <>
          <ul className="interest-rows">
            {shown.map((i) => (
              <li key={i.id} aria-label={`${KIND_LABEL[i.kind]} ${i.key}`} className="interest-row">
                <span className="card-kind">{KIND_LABEL[i.kind]}</span>
                <span className="grow">
                  <strong>{i.key}</strong>
                  <small className="meta">
                    {i.correction !== null
                      ? "set by you"
                      : `learned from ${i.evidence} signal${i.evidence === 1 ? "" : "s"}`}
                  </small>
                </span>
                <InterestBar weight={i.weight} />
                {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would need a legend */}
                <span className="segmented" role="group" aria-label={`${i.key}: more or less`}>
                  <button
                    type="button"
                    className="small"
                    aria-pressed={i.correction !== null && i.correction > 0}
                    aria-label={`More of this: ${i.key}`}
                    onClick={() =>
                      void correct(
                        i.kind,
                        i.key,
                        i.correction !== null && i.correction > 0 ? null : 1,
                      )
                    }
                  >
                    More of this
                  </button>
                  <button
                    type="button"
                    className="small"
                    aria-pressed={i.correction !== null && i.correction < 0}
                    aria-label={`Less of this: ${i.key}`}
                    onClick={() =>
                      void correct(
                        i.kind,
                        i.key,
                        i.correction !== null && i.correction < 0 ? null : -1,
                      )
                    }
                  >
                    Less of this
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {interests.length > INTERESTS_SHOWN ? (
            <button
              type="button"
              className="quiet-action"
              aria-expanded={all}
              onClick={() => setAll((open) => !open)}
            >
              {all ? `Show the ${INTERESTS_SHOWN} strongest` : `Show all ${interests.length}`}
            </button>
          ) : null}
        </>
      ) : null}
      <form
        onSubmit={(e) => void add(e, 1)}
        className="inline-form settings-add"
        aria-label="Correct an interest"
      >
        <select
          aria-label="Kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as InterestKind)}
        >
          {(Object.keys(KIND_LABEL) as InterestKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <input
          aria-label="Name"
          placeholder={INTEREST_ASK[kind]}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        {/* The two answers are one thing: on a phone they go to the next line together. */}
        <span className="settings-add-answers">
          <button type="submit">Want more</button>
          <button type="button" onClick={(e) => void add(e, -1)}>
            Want less
          </button>
        </span>
      </form>
    </section>
  );
}

/** The app's keyboard shortcuts (handled in `Shell.tsx` and `Library.tsx`). */
const SHORTCUTS: [string, string][] = [
  ["/", "Search"],
  ["n", "Add"],
  ["j / k", "Next and previous row in the Library"],
  ["Enter", "Open the focused row"],
  ["e", "Mark the focused Reading row as read"],
  ["a", "Archive the focused row"],
  ["x", "Select the focused row in the Library, for doing one thing to several"],
  ["z", "Undo a move or a delete, while its notice shows"],
  ["Escape", "Close a menu or dialog, or end selecting"],
];

/** Feeds' own keys, Feedbin's (handled in `Periodicals.tsx`, decision 439). */
const PERIODICALS_SHORTCUTS: [string, string][] = [
  ["j / ↓", "Open the next entry"],
  ["k / ↑", "Open the previous entry"],
  ["m", "Mark the open entry read or unread"],
  ["s", "Save the open entry to the Library"],
  ["v", "Open the original page"],
  ["c", "Switch between the feed's version and the full page"],
  ["Shift+A", "Mark all as read"],
  ["r", "Check for new entries"],
  ["Escape", "Back to the list (on a phone)"],
];

/** The shortcuts, with the switch that turns those of one character off (#864). */
function ShortcutsSection() {
  const on = useShortcuts();
  return (
    <section aria-labelledby="shortcuts" id="shortcuts-section" className="settings-section">
      <h2 id="shortcuts">Keyboard shortcuts</h2>
      <p className="muted">They work anywhere except while typing in a field.</p>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          onChange={(event) => setShortcuts(event.target.checked)}
        />{" "}
        <span>
          Use shortcuts of a single key
          <small className="muted">
            Turn them off if speech input or a stray key sets them off. Escape, Enter and the arrow
            keys still work. Saved on this browser.
          </small>
        </span>
      </label>
      <ShortcutList shortcuts={SHORTCUTS} />
      <h3>In the reader</h3>
      <ShortcutList shortcuts={READER_SHORTCUTS} />
      <h3>In Feeds</h3>
      <ShortcutList shortcuts={PERIODICALS_SHORTCUTS} />
    </section>
  );
}

function ShortcutList({ shortcuts }: { shortcuts: [string, string][] }) {
  return (
    <dl className="shortcut-list">
      {shortcuts.map(([keys, what]) => (
        <div key={keys}>
          <dt>
            {keys.split(" / ").map((k, i) => (
              <span key={k}>
                {i > 0 ? " / " : null}
                <kbd>{k}</kbd>
              </span>
            ))}
          </dt>
          <dd>{what}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * What became of a field's last save, after the field's own words (decision 825). "Saving…" and
 * "Saved" are for the eye, where the change was made; the form's one status line says "Saved" to
 * a screen reader, so they are kept out of the field's name.
 */
function SaveMark({ save, field }: { save: Autosave<string>; field: string }) {
  const failed = save.failures.some((failure) => failure.fields.includes(field));
  const mark = save.mark?.fields.includes(field) ? save.mark : null;
  if (!failed && !mark) return null;
  return (
    <small className="save-mark" aria-hidden="true">
      {failed ? "Not saved" : mark?.state === "saving" ? "Saving…" : "Saved"}
    </small>
  );
}

/**
 * A save that failed: the reason, and a way to try again. Fields sent together failed together,
 * so the reason is given once, under the first of them. It stays until the field is sent again,
 * whatever else is saved meanwhile.
 */
function SaveFailure({ save, field }: { save: Autosave<string>; field: string }) {
  const failure = save.failures.find((f) => f.fields[0] === field);
  if (!failure) return null;
  return (
    <p className="save-failure" role="alert">
      Not saved: {failure.message}{" "}
      <button type="button" className="quiet-action" onClick={save.retry}>
        Try again
      </button>
    </p>
  );
}

/** A field of the form that saves itself: its words, what became of its save, and the control. */
function Field({
  save,
  name,
  label,
  help,
  check = false,
  narrow = false,
  children,
}: {
  save: Autosave<string>;
  name: string;
  /** Short, so that "Saved" fits on its line at every width; what it means goes in `help`. */
  label: string;
  help?: string;
  /** A box to tick: the box comes before its words. */
  check?: boolean;
  narrow?: boolean;
  children: ReactNode;
}) {
  const mark = <SaveMark save={save} field={name} />;
  const hint = help ? <small className="muted">{help}</small> : null;
  return (
    <div className="field">
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the control is the field's child. */}
      <label className={check ? "check" : narrow ? "narrow-field" : undefined}>
        {check ? (
          <>
            {children}
            <span>
              {label} {mark}
              {hint}
            </span>
          </>
        ) : (
          <>
            <span>
              {label} {mark}
            </span>
            {children}
            {hint}
          </>
        )}
      </label>
      <SaveFailure save={save} field={name} />
    </div>
  );
}

/**
 * The parts of Membership (decision 826). The page shows one at a time, and the address names
 * it, so a reload, a copied link and Back open the same one. The card is Membership itself.
 * `about` is the line under a part's name where the parts are a list (a phone, an upright tablet).
 */
export const PARTS = [
  { id: "card", label: "Your card", about: "" },
  {
    id: "librarian",
    label: "The Librarian",
    about: "What it looks for, how often it writes to you, and your notes to it.",
  },
  {
    id: "about-you",
    label: "About you",
    about: "What the Librarian knows about you, and your interest profile.",
  },
  {
    id: "publicist",
    label: "The Publicist",
    about: "What it may pitch, how often, and your notes to it.",
  },
  {
    id: "runs",
    label: "The Librarian's runs",
    about: "What each run did, and how much of what it wrote is found in its sources.",
  },
  { id: "invitations", label: "Invitations", about: "Invite someone, and see who joined." },
  {
    id: "connections",
    label: "Extension and assistants",
    about: "Save from Chrome, and let an assistant use your library.",
  },
  {
    id: "data",
    label: "Your data",
    about: "Download everything your library keeps, and ask about it.",
  },
  {
    id: "account",
    label: "Account",
    about: "Your e-mail address, your ways to sign in, and deleting your account.",
  },
  {
    id: "device",
    label: "This device",
    about: "Notifications, offline copies, appearance, reading and keyboard shortcuts.",
  },
] as const;

/**
 * A device with nothing to point with (a phone, a tablet without a trackpad) is taken to have no
 * keyboard either, so the shortcuts are not listed there (#390). The question is asked of every
 * pointer the device has: an iPad beside a trackpad lists them.
 */
export const NO_KEYBOARD = NO_HOVER;
const DEVICE_WITHOUT_KEYS = "Notifications, offline copies, appearance and reading.";

export type PartId = (typeof PARTS)[number]["id"];

/** A part's address. */
export const partHref = (id: PartId): string =>
  id === "card" ? "/membership" : `/membership?section=${id}`;

/** The part an address names; the card for none, or for a name this page does not know. */
export function partFrom(search: string): PartId {
  const named = new URLSearchParams(search).get("section");
  return PARTS.find((part) => part.id === named)?.id ?? "card";
}

/**
 * The width under which the parts are a list of their own and a part is a page of its own, with
 * a way back; above it the list stays beside the part. Nothing in riso.css repeats the number.
 */
const NARROW = "(max-width: 900px)";

/**
 * The settings of a part that save by themselves (decision 825): the fields, and one line that
 * says "Saved" to a screen reader. Leaving a field, or the form, sends what was typed.
 */
function SavedForm({ save, children }: { save: Autosave<string>; children: ReactNode }) {
  return (
    <form
      className="settings"
      onSubmit={(event) => {
        event.preventDefault();
        save.leave();
      }}
      onBlur={save.leave}
    >
      <p className="visually-hidden" role="status">
        {save.mark?.state === "saved" ? "Saved" : ""}
      </p>
      {children}
    </form>
  );
}

/** The start of the name of a connector's field among the form's fields. */
const CONNECTOR = "connector.";

/** The part a field that saves itself is in. */
function partOf(field: string): PartId {
  return field.startsWith("publicist.") ? "publicist" : "librarian";
}

/**
 * A save that failed in a part that is not the one shown. Words typed in a part are sent as the
 * page turns to another, so the answer can come when their field is out of sight: it is said
 * here, once for each part, with the way to that part and to try again.
 */
function FailedElsewhere({ save, shown }: { save: Autosave<string>; shown: PartId }) {
  const parts = new Map<PartId, string>();
  for (const failure of save.failures) {
    const part = partOf(failure.fields[0] ?? "");
    if (part !== shown && !parts.has(part)) parts.set(part, failure.message);
  }
  return [...parts].map(([part, message]) => (
    <p key={part} className="save-failure elsewhere" role="alert">
      A change under <a href={partHref(part)}>{PARTS.find((p) => p.id === part)?.label}</a> was not
      saved: {message}{" "}
      <button type="button" className="quiet-action" onClick={save.retry}>
        Try again
      </button>
    </p>
  ));
}

/** Membership: the card, and the settings, notes, account and device, a part at a time. */
export function MembershipPage({
  api,
  search,
}: {
  api: Api;
  /** The address's query string, from the router; a new one (a link, Back) shows another part. */
  search?: string;
}) {
  const [membership, setMembership] = useState<Membership | null>(null);
  const [interests, setInterestsText] = useState("");
  const [exclusions, setExclusions] = useState("");
  const [boldness, setBoldness] = useState<MembershipSettings["boldness"]>("balanced");
  const [frequency, setFrequency] = useState<MembershipSettings["bulletinFrequency"]>("daily");
  const [push, setPush] = useState(false);
  const [recall, setRecall] = useState(true);
  const [notes, setNotes] = useState("");
  const [connectors, setConnectors] = useState<Record<string, Record<string, string>>>({});
  const [publicist, setPublicist] = useState<PublicistSettings>({
    formats: ["x", "linkedin", "article"],
    pitchesPerWeek: 3,
    notes: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const show = useCallback((m: Membership) => {
    setMembership(m);
    setInterestsText(m.settings.interests.join("\n"));
    setExclusions(m.settings.exclusions.join("\n"));
    setBoldness(m.settings.boldness);
    setFrequency(m.settings.bulletinFrequency);
    setPush(m.settings.pushNotifications);
    setRecall(m.settings.recall);
    setNotes(m.notes);
    setConnectors(m.settings.connectors);
    setPublicist(m.settings.publicist);
  }, []);
  useEffect(() => {
    void attempt;
    setError(null);
    api
      .membership()
      .then(show)
      .catch((e: Error) => setError(e.message));
  }, [api, show, attempt]);

  /**
   * Saves the named fields as they stand (decision 825). Only they are sent, down to one of the
   * Publicist's settings and one field of one connector, and the API changes nothing else, so a
   * change made on another device to a field this page did not touch is kept. The form keeps what
   * was typed: the answer is not shown again, or it would rewrite a field that is still being
   * written in.
   */
  const refused = (field: string) =>
    field === "interests"
      ? listRefused(interests)
      : field === "exclusions"
        ? listRefused(exclusions)
        : null;
  const save = useAutosave<string>(async (fields) => {
    const settings: MembershipSettingsUpdate = {};
    const update: MembershipUpdate = {};
    for (const field of fields) {
      if (field === "interests") settings.interests = lines(interests);
      else if (field === "exclusions") settings.exclusions = lines(exclusions);
      else if (field === "boldness") settings.boldness = boldness;
      else if (field === "frequency") settings.bulletinFrequency = frequency;
      else if (field === "push") settings.pushNotifications = push;
      else if (field === "recall") settings.recall = recall;
      else if (field === "notes") update.notes = notes;
      else if (field === "publicist.formats")
        settings.publicist = { ...settings.publicist, formats: publicist.formats };
      else if (field === "publicist.pitches")
        settings.publicist = { ...settings.publicist, pitchesPerWeek: publicist.pitchesPerWeek };
      else if (field === "publicist.notes")
        settings.publicist = { ...settings.publicist, notes: publicist.notes };
      else if (field.startsWith(CONNECTOR)) {
        // "connector.<kind>.<field>": a connector's kind has no dot in it.
        const [kind = "", ...name] = field.slice(CONNECTOR.length).split(".");
        settings.connectors = {
          ...settings.connectors,
          [kind]: {
            ...settings.connectors?.[kind],
            [name.join(".")]: connectors[kind]?.[name.join(".")] ?? "",
          },
        };
      }
    }
    if (Object.keys(settings).length > 0) update.settings = settings;
    if (Object.keys(update).length > 0) await api.updateMembership(update);
  }, refused);

  const narrow = useMedia(NARROW);
  const keys = !useMedia(NO_KEYBOARD);
  const id = partFrom(search ?? (typeof window === "undefined" ? "" : window.location.search));
  const part = PARTS.find((p) => p.id === id) ?? PARTS[0];
  usePageTitle(id === "card" ? null : part.label);
  // What was typed in a part is sent when the page turns to another, whatever took it there.
  const leave = save.leave;
  useEffect(() => {
    void id;
    return leave;
  }, [id, leave]);

  /** Where the parts are a list of their own, a part is a page: its name, and the way back. */
  const paged = narrow && id !== "card";
  const head = (
    <>
      {paged ? (
        <nav className="reader-bar page-bar" aria-label="Section">
          <a className="icon-button" href={partHref("card")} aria-label="Back to Membership">
            <Icon name="back" size={18} />
          </a>
        </nav>
      ) : null}
      <PageHeader title={paged ? part.label : "Membership"} />
    </>
  );
  // Only the Librarian's and the Publicist's parts show what `GET /membership` answers, so only
  // they wait for it: the rest opens without it, This device also without a connection (#944).
  const waiting = error ? (
    <Failure message={error} onRetry={() => setAttempt((n) => n + 1)} />
  ) : (
    <Loading />
  );

  const librarian = !membership ? (
    waiting
  ) : (
    <SavedForm save={save}>
      <fieldset aria-label="Librarian" id="librarian-section">
        <legend>The Librarian</legend>
        {membership.rest ? (
          <p className="notice" role="note">
            {restingLine(membership.rest.until)}
          </p>
        ) : null}
        <p className="muted">
          The Librarian reads these on every run. A change is saved as you make it, and it follows
          it from its next run.
        </p>
        <Field save={save} name="interests" label="Interests (one per line)">
          <textarea
            rows={3}
            value={interests}
            onChange={(e) => {
              setInterestsText(e.target.value);
              save.changed("interests", "typing");
            }}
          />
        </Field>
        <Field
          save={save}
          name="exclusions"
          label="Exclusions (one per line)"
          help="Subjects, sites or authors never to suggest."
        >
          <textarea
            rows={3}
            value={exclusions}
            onChange={(e) => {
              setExclusions(e.target.value);
              save.changed("exclusions", "typing");
            }}
          />
        </Field>
        <div className="field-row">
          <Field save={save} name="boldness" label="How bold it may be">
            <select
              value={boldness}
              onChange={(e) => {
                setBoldness(e.target.value as MembershipSettings["boldness"]);
                save.changed("boldness", "now");
              }}
            >
              <option value="cautious">Cautious</option>
              <option value="balanced">Balanced</option>
              <option value="bold">Bold</option>
            </select>
          </Field>
          <Field save={save} name="frequency" label="Bulletin frequency">
            <select
              value={frequency}
              onChange={(e) => {
                setFrequency(e.target.value as MembershipSettings["bulletinFrequency"]);
                save.changed("frequency", "now");
              }}
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
            </select>
          </Field>
        </div>
        <Field save={save} name="push" label="At most one push notification a day" check>
          <input
            type="checkbox"
            checked={push}
            onChange={(e) => {
              setPush(e.target.checked);
              save.changed("push", "now");
            }}
          />
        </Field>
        <Field
          save={save}
          name="recall"
          label="Recall cards"
          help="Up to two questions a day on what you highlighted."
          check
        >
          <input
            type="checkbox"
            checked={recall}
            onChange={(e) => {
              setRecall(e.target.checked);
              save.changed("recall", "now");
            }}
          />
        </Field>
        <Field save={save} name="notes" label="Notes to the Librarian">
          <textarea
            rows={6}
            maxLength={LIBRARIAN_NOTES_MAX}
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              save.changed("notes", "typing");
            }}
          />
        </Field>
      </fieldset>
      {membership.connectorSections.map((section) => (
        <fieldset key={section.kind}>
          <legend>{section.label}</legend>
          {section.fields.map((field) => (
            <Field
              key={field.name}
              save={save}
              name={`${CONNECTOR}${section.kind}.${field.name}`}
              label={field.label}
              {...(field.help ? { help: field.help } : {})}
            >
              <input
                type={field.type === "url" ? "url" : "text"}
                maxLength={CONNECTOR_FIELD_MAX}
                value={connectors[section.kind]?.[field.name] ?? ""}
                onChange={(e) => {
                  setConnectors((all) => ({
                    ...all,
                    [section.kind]: {
                      ...all[section.kind],
                      [field.name]: e.target.value,
                    },
                  }));
                  save.changed(`${CONNECTOR}${section.kind}.${field.name}`, "typing");
                }}
              />
            </Field>
          ))}
        </fieldset>
      ))}
    </SavedForm>
  );

  const publicistPart = !membership ? (
    waiting
  ) : (
    <SavedForm save={save}>
      <fieldset aria-label="Publicist" id="publicist-section">
        <legend>The Publicist</legend>
        <p className="muted">
          Pitches follow how much you read and highlight: none in a quiet week, up to the number
          below in a busy one. A change is saved as you make it.
        </p>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset inside a fieldset would need a legend's layout. */}
        <div className="field" role="group" aria-labelledby="pitch-formats">
          <span id="pitch-formats" className="field-words">
            What it may pitch <SaveMark save={save} field="publicist.formats" />
          </span>
          <div className="check-row">
            {(Object.keys(FORMAT_LABEL) as PitchFormat[]).map((format) => (
              <label key={format} className="check">
                <input
                  type="checkbox"
                  checked={publicist.formats.includes(format)}
                  disabled={publicist.formats.length === 1 && publicist.formats.includes(format)}
                  onChange={(e) => {
                    setPublicist((p) => ({
                      ...p,
                      formats: e.target.checked
                        ? [...p.formats, format]
                        : p.formats.filter((f) => f !== format),
                    }));
                    save.changed("publicist.formats", "now");
                  }}
                />
                {FORMAT_LABEL[format]}
              </label>
            ))}
          </div>
          <SaveFailure save={save} field="publicist.formats" />
        </div>
        <Field save={save} name="publicist.pitches" label="Most pitches a week" narrow>
          <input
            type="number"
            min={0}
            max={10}
            value={publicist.pitchesPerWeek}
            onChange={(e) => {
              setPublicist((p) => ({
                ...p,
                pitchesPerWeek: Math.max(0, Math.min(10, Math.round(Number(e.target.value) || 0))),
              }));
              save.changed("publicist.pitches", "typing");
            }}
          />
        </Field>
        <Field save={save} name="publicist.notes" label="Notes to the Publicist">
          <textarea
            rows={3}
            maxLength={PUBLICIST_NOTES_MAX}
            value={publicist.notes}
            onChange={(e) => {
              setPublicist((p) => ({ ...p, notes: e.target.value }));
              save.changed("publicist.notes", "typing");
            }}
          />
        </Field>
      </fieldset>
    </SavedForm>
  );

  const shown: Record<PartId, ReactNode> = {
    card: <MembershipCardSection api={api} />,
    librarian,
    "about-you": (
      <>
        <OwnerMemorySection api={api} />
        <InterestProfileSection api={api} />
      </>
    ),
    publicist: publicistPart,
    runs: <LibrarianRunsSection api={api} />,
    invitations: <InvitationsSection api={api} />,
    account: (
      <>
        <EmailSection api={api} />
        <SignInWaysSection api={api} />
        <DeleteAccountSection api={api} />
        <TermsLine />
      </>
    ),
    connections: <ConnectionsSection api={api} />,
    data: (
      <>
        <DownloadSection api={api} />
        <DataRequestsSection api={api} />
      </>
    ),
    device: (
      <>
        <ThisDeviceSection api={api} pushOn={membership ? push : null} />
        <div id="appearance-section">
          <LanguageSetting />
          <AppearanceSetting />
        </div>
        <div id="reading-section">
          <ReadingSetting />
        </div>
        {keys ? <ShortcutsSection /> : null}
      </>
    ),
  };

  if (narrow)
    return (
      <div className="settings-page">
        {head}
        {paged ? (
          // The part's name is the page's title here, so the heading that repeats it is not drawn.
          <>
            <FailedElsewhere save={save} shown={id} />
            <div className="settings-part named" key={id}>
              {shown[id]}
            </div>
          </>
        ) : (
          <>
            <FailedElsewhere save={save} shown={id} />
            {shown.card}
            <nav aria-label="Membership sections" className="settings-parts">
              <ul>
                {PARTS.filter((p) => p.id !== "card").map((p) => (
                  <li key={p.id}>
                    <a href={partHref(p.id)}>
                      <strong>{p.label}</strong>
                      <small>{p.id === "device" && !keys ? DEVICE_WITHOUT_KEYS : p.about}</small>
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          </>
        )}
      </div>
    );
  return (
    <div className="settings-page">
      {head}
      <div className="settings-layout">
        <nav aria-label="Membership sections" className="settings-contents">
          <ul>
            {PARTS.map((p) => (
              <li key={p.id}>
                <a href={partHref(p.id)} aria-current={p.id === id ? "page" : undefined}>
                  {p.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="settings-main">
          <FailedElsewhere save={save} shown={id} />
          <div className="settings-part" key={id}>
            {shown[id]}
          </div>
        </div>
      </div>
    </div>
  );
}
