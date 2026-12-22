/**
 * The admin page: which model does each AI feature use (decision 179). Settings apply to every
 * account and take effect within seconds, without a deploy. Changing the model behind search by
 * meaning re-embeds every library, so that change asks first and shows its progress.
 */
import type {
  AiCatalogueModel,
  AiModelKind,
  AiSetting,
  AiSettings,
  AiWorkload,
  AiWorkloadState,
  CreatedInvite,
  Invite,
  WebSearchTrial,
} from "@library/schema";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { BackgroundJobs } from "./BackgroundJobs";
import { config } from "./config";
import { Failure, Loading, PageHeader } from "./Layout";
import { ago, day, exact } from "./when";

/** What each workload is called on the page and what it does, in the product's words. */
export const FEATURES: Record<AiWorkload, { name: string; does: string }> = {
  summarise: {
    name: "Summaries and Topics",
    does: "Writes the summary, key points and “why this matters to you” of every save, and suggests its tags and Topics.",
  },
  decide: {
    name: "Quick decisions",
    does: "Answers the small questions about every save: its type, whether it goes in the queue, its triage score, which tags and Topics fit, and whether two highlights are related. Unsure answers go on to the Links model.",
  },
  relate: {
    name: "Links and concept pages",
    does: "Explains how two highlights are linked, with quotes as evidence, and writes concept pages.",
  },
  embed: {
    name: "Search by meaning",
    does: "Turns items, highlights, notes and concept pages into vectors, for search by meaning and for finding related highlights.",
  },
  agent: {
    name: "Librarian and Publicist",
    does: "Runs the daily review, reads Periodicals, proposes Acquisitions, answers in the Bulletin, and writes pitches and drafts.",
  },
  repair: {
    name: "Extraction repair",
    does: "Turns a page's raw HTML into clean text when both extractors fail.",
  },
  transcribe: {
    name: "Transcripts",
    does: "Turns the speech in audio and video files into timed transcripts.",
  },
  watch: {
    name: "Watching videos",
    does: "Watches YouTube videos: a transcript when there are no captions, and the visual pass of slides, code and diagrams.",
  },
  websearch: {
    name: "Web search",
    does: "Searches the web on your Topics for the Librarian, which suggests what it finds as Acquisitions.",
  },
  describe: {
    name: "Describing pictures",
    does: "Describes the images, PDF regions and video frames you capture, and the first figures of an article, so they can be found by search. Needs a model that reads images.",
  },
  recipe: {
    name: "Feeds from pages",
    does: "Writes the recipe that reads a page's list of articles, once, when somebody asks for a feed of a page that has none, and again when you ask for a repair. The checks afterwards use no model.",
  },
};

const OTHER = "__other";

/**
 * A workload's models, best first: by the workload's measured score, then the unscored ones by
 * price (decision 400).
 */
export function rankedModels(
  catalogue: AiCatalogueModel[],
  kind: AiModelKind,
  workload: AiWorkload,
): AiCatalogueModel[] {
  const score = (m: AiCatalogueModel) => m.scores?.[workload] ?? -1;
  const cost = (m: AiCatalogueModel) => m.price.input + m.price.output;
  return catalogue
    .filter((m) => m.kind === kind)
    .sort((a, b) => score(b) - score(a) || cost(a) - cost(b));
}

const dollars = (n: number) => `$${n < 1 ? Number(n.toPrecision(2)) : Number(n.toFixed(2))}`;

/** What the picker shows for a model: its name, provider, score on this workload and price. */
export function modelOption(m: AiCatalogueModel, workload: AiWorkload): string {
  const score = m.scores?.[workload];
  const parts = [`${m.label} (${m.provider})`];
  parts.push(score === undefined ? "not scored" : `scored ${score.toFixed(2)}`);
  if (m.kind === "search") parts.push(`${dollars(m.price.input / 1000)} per 1,000 searches`);
  else if (m.kind === "speech") parts.push(`${dollars((m.price.input * 3600) / 1e6)} per hour`);
  else if (m.price.output > 0)
    parts.push(`${dollars(m.price.input)} in, ${dollars(m.price.output)} out per M tokens`);
  else parts.push(`${dollars(m.price.input)} per M tokens`);
  return parts.join(" · ");
}

const PRICE_UNIT: Record<AiModelKind, string> = {
  chat: "US dollars per million tokens",
  decision: "US dollars per million tokens",
  embedding: "US dollars per million tokens",
  video: "US dollars per million tokens",
  speech: "US dollars per million seconds of audio",
  search: "US dollars per million searches",
};

/** A setting for a model picked from the catalogue: its request options and list price. */
function fromCatalogue(
  entry: AiCatalogueModel,
  draft: AiSetting,
  embedDimensions: number,
): AiSetting {
  const price = entry.price;
  switch (draft.kind) {
    case "chat":
      return { ...draft, model: entry.model, price };
    case "decision":
      return { ...draft, model: entry.model, caseField: entry.caseField ?? draft.caseField, price };
    case "embedding":
      return {
        ...draft,
        model: entry.model,
        protocol: entry.protocol === "openai" ? "openai" : "workers-ai",
        dimensions: entry.dimensions ?? embedDimensions,
        minSimilarity: entry.minSimilarity ?? draft.minSimilarity,
        price,
      };
    case "video":
      return { ...draft, model: entry.model, price };
    case "speech":
      return {
        ...draft,
        model: entry.model,
        chunkBytes: entry.chunkBytes ?? draft.chunkBytes,
        price,
      };
    case "search":
      return { ...draft, model: entry.model, limit: entry.limit ?? draft.limit, price };
  }
}

const same = (a: AiSetting, b: AiSetting) => JSON.stringify(a) === JSON.stringify(b);

function embeddingSwitch(a: AiSetting, b: AiSetting): boolean {
  return (
    a.kind === "embedding" &&
    b.kind === "embedding" &&
    (a.model !== b.model || a.protocol !== b.protocol || a.dimensions !== b.dimensions)
  );
}

function ModelPicker({
  label,
  value,
  models,
  workload,
  onPick,
  allowNone,
}: {
  label: string;
  value: string | undefined;
  /** Best first, as `rankedModels` orders them. */
  models: AiCatalogueModel[];
  workload: AiWorkload;
  onPick: (model: string | null) => void;
  allowNone?: boolean;
}) {
  const known = value === undefined || models.some((m) => m.model === value);
  const [other, setOther] = useState(!known);
  // What was last typed in the name field: a value from anywhere else ("Undo changes", "Reset to
  // default") shows the list or the field as that value needs (#274).
  const typed = useRef<string | null>(null);
  // Only a value that changed is followed. The effect of the first draw has nothing to follow,
  // and it runs a moment after that draw: it once undid "Another model…" picked in that moment,
  // which is how the page's test failed now and then.
  const followed = useRef({ value, known });
  useEffect(() => {
    if (followed.current.value === value && followed.current.known === known) return;
    followed.current = { value, known };
    if ((value ?? "") !== typed.current) setOther(!known);
  }, [value, known]);
  const selected = other ? OTHER : (value ?? "");
  return (
    <>
      <label>
        {label}{" "}
        <select
          value={selected}
          onChange={(e) => {
            const next = e.target.value;
            setOther(next === OTHER);
            if (next === OTHER) return;
            onPick(next === "" ? null : next);
          }}
        >
          {allowNone ? <option value="">None</option> : null}
          {models.map((m) => (
            <option key={m.model} value={m.model}>
              {modelOption(m, workload)}
            </option>
          ))}
          <option value={OTHER}>Another model…</option>
        </select>
      </label>
      {other ? (
        <label style={{ display: "block", marginTop: "0.25rem" }}>
          {label} name{" "}
          <input
            value={value ?? ""}
            placeholder="provider/model"
            onChange={(e) => {
              typed.current = e.target.value;
              onPick(e.target.value || null);
            }}
          />
        </label>
      ) : null}
    </>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div style={{ margin: "0.5rem 0" }}>{children}</div>;
}

function FeatureSection({
  state,
  settings,
  onSave,
  onReset,
}: {
  state: AiWorkloadState;
  settings: AiSettings;
  onSave: (setting: AiSetting) => Promise<void>;
  onReset: () => Promise<void>;
}) {
  const feature = FEATURES[state.workload];
  const [draft, setDraft] = useState<AiSetting>(state.current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // When the saved setting changes (after a save, a reset or a reload of the page's data), the
  // form starts again from it. Done during render rather than in an effect: an effect that ran
  // late, such as the one after mounting, would wipe an edit made in the meantime.
  const [saved, setSaved] = useState<AiSetting>(state.current);
  if (!same(saved, state.current)) {
    setSaved(state.current);
    setDraft(state.current);
  }
  const models = rankedModels(settings.catalogue, state.kind, state.workload);
  const entry = settings.catalogue.find((m) => m.model === draft.model);
  const changed = !same(draft, state.current);
  const reindex = embeddingSwitch(state.current, draft);
  const wrongSize =
    draft.kind === "embedding" && draft.dimensions !== settings.embedDimensions
      ? `This model makes vectors of ${draft.dimensions} dimensions; the search index holds ${settings.embedDimensions}.`
      : null;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function pick(model: string | null) {
    if (!model) return;
    const known = settings.catalogue.find((m) => m.model === model && m.kind === state.kind);
    setDraft(known ? fromCatalogue(known, draft, settings.embedDimensions) : { ...draft, model });
  }

  return (
    <section aria-label={feature.name} className="workload-row">
      <div className="workload-head">
        <div className="grow">
          <h2>{feature.name}</h2>
          <small className="muted">{feature.does}</small>
        </div>
        <p className="workload-model">
          <strong>
            {settings.catalogue.find((m) => m.model === state.current.model)?.label ??
              state.current.model}
          </strong>
          <small className="muted">
            {state.changed ? `changed ${ago(state.changed.at)}` : "the default"}
          </small>
        </p>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      <details className="workload-form" open={changed || undefined}>
        <summary>Change{changed ? " (unsaved)" : ""}</summary>
        <Row>
          <ModelPicker
            label="Model"
            value={draft.model}
            models={models}
            workload={state.workload}
            onPick={pick}
          />
          {entry?.note ? <small style={{ display: "block" }}>{entry.note}</small> : null}
        </Row>
        {draft.kind === "chat" && state.workload !== "agent" ? (
          <Row>
            <ModelPicker
              label="Fallback"
              value={draft.fallback}
              models={models.filter((m) => m.model !== draft.model)}
              workload={state.workload}
              allowNone
              onPick={(fallback) => {
                const { fallback: _old, ...rest } = draft;
                setDraft(fallback ? { ...rest, fallback } : rest);
              }}
            />
            <small style={{ display: "block" }}>Answers when the model fails.</small>
          </Row>
        ) : null}
        {draft.kind === "decision" && !entry ? (
          <Row>
            <label>
              Request shape{" "}
              <select
                value={draft.caseField}
                onChange={(e) =>
                  setDraft({ ...draft, caseField: e.target.value as "input" | "state" })
                }
              >
                <option value="state">SystemOne (case in “state”)</option>
                <option value="input">Google Decisions (case in “input”)</option>
              </select>
            </label>
          </Row>
        ) : null}
        {draft.kind === "embedding" ? (
          <>
            {!entry ? (
              <Row>
                <label>
                  Request shape{" "}
                  <select
                    value={draft.protocol}
                    onChange={(e) =>
                      setDraft({ ...draft, protocol: e.target.value as "workers-ai" | "openai" })
                    }
                  >
                    <option value="workers-ai">Workers AI</option>
                    <option value="openai">OpenAI embeddings</option>
                  </select>
                </label>{" "}
                <label>
                  Dimensions{" "}
                  <input
                    type="number"
                    value={draft.dimensions}
                    onChange={(e) => setDraft({ ...draft, dimensions: Number(e.target.value) })}
                    style={{ width: "6rem" }}
                  />
                </label>
              </Row>
            ) : null}
            <Row>
              <label>
                Least similarity for a match{" "}
                <input
                  type="number"
                  step="0.01"
                  min="-1"
                  max="1"
                  value={draft.minSimilarity}
                  onChange={(e) => setDraft({ ...draft, minSimilarity: Number(e.target.value) })}
                  style={{ width: "5rem" }}
                />
              </label>
            </Row>
          </>
        ) : null}
        {draft.kind === "speech" && !entry ? (
          <Row>
            <label>
              Bytes of audio per request{" "}
              <input
                type="number"
                value={draft.chunkBytes}
                onChange={(e) => setDraft({ ...draft, chunkBytes: Number(e.target.value) })}
              />
            </label>
          </Row>
        ) : null}
        {draft.kind === "search" ? (
          <Row>
            <label>
              Results per search{" "}
              <input
                type="number"
                min="1"
                max="10"
                value={draft.limit}
                onChange={(e) => setDraft({ ...draft, limit: Number(e.target.value) })}
                style={{ width: "4rem" }}
              />
            </label>
          </Row>
        ) : null}
        <Row>
          <fieldset>
            <legend>
              <small>Price, in {PRICE_UNIT[state.kind]}, at which each call is booked</small>
            </legend>
            <label>
              In{" "}
              <input
                type="number"
                step="any"
                min="0"
                value={draft.price.input}
                onChange={(e) =>
                  setDraft({ ...draft, price: { ...draft.price, input: Number(e.target.value) } })
                }
                style={{ width: "6rem" }}
              />
            </label>{" "}
            {state.kind === "speech" || state.kind === "search" ? null : (
              <label>
                Out{" "}
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={draft.price.output}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      price: { ...draft.price, output: Number(e.target.value) },
                    })
                  }
                  style={{ width: "6rem" }}
                />
              </label>
            )}
          </fieldset>
        </Row>
        {wrongSize ? <p role="alert">{wrongSize}</p> : null}
        {reindex && !wrongSize ? (
          <p role="note">
            Vectors from two models cannot be compared, so saving re-embeds every library with the
            new model. Search uses keywords only until that is done.
          </p>
        ) : null}
        <Row>
          <button
            type="button"
            disabled={!changed || busy || Boolean(wrongSize) || !draft.model.trim()}
            onClick={() => void run(() => onSave(draft))}
          >
            {reindex ? "Save and re-embed the library" : "Save"}
          </button>{" "}
          {changed ? (
            <button type="button" disabled={busy} onClick={() => setDraft(state.current)}>
              Undo changes
            </button>
          ) : null}{" "}
          {state.changed ? (
            <button type="button" disabled={busy} onClick={() => void run(onReset)}>
              Reset to default
            </button>
          ) : null}
        </Row>
      </details>
    </section>
  );
}

/** One real search with the provider in use, to see that its key in the gateway works. */
function TryWebSearch({ api }: { api: Api }) {
  const [query, setQuery] = useState("personal knowledge management");
  const [busy, setBusy] = useState(false);
  const [trial, setTrial] = useState<WebSearchTrial | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setError(null);
    try {
      setTrial(await api.tryWebSearch(query));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Row>
      <label>
        Try a search{" "}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: "18rem" }}
        />
      </label>{" "}
      <button type="button" disabled={busy || query.trim().length < 2} onClick={() => void run()}>
        {busy ? "Searching…" : "Search"}
      </button>
      <small style={{ display: "block" }}>One real search, booked to your account.</small>
      {error ? <p role="alert">{error}</p> : null}
      {trial ? (
        <div role="status" aria-label="Search result">
          {trial.ok ? (
            <>
              <p>
                {trial.provider} answered with {trial.results.length} result
                {trial.results.length === 1 ? "" : "s"}:
              </p>
              <ul>
                {trial.results.map((r) => (
                  <li key={r.url}>
                    <a href={r.url} target="_blank" rel="noreferrer">
                      {r.title}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>
              {trial.provider} failed: {trial.error}
            </p>
          )}
        </div>
      ) : null}
    </Row>
  );
}

function ReembedStatus({ settings, onRestart }: { settings: AiSettings; onRestart: () => void }) {
  const run = settings.reembed;
  if (!run) return null;
  const label = settings.catalogue.find((m) => m.model === run.model)?.label ?? run.model;
  return (
    <p role="status" aria-label="Re-embedding">
      {run.running ? (
        <>
          Re-embedding the library with {label}: {run.done} of {run.total} done.{" "}
          <button type="button" onClick={onRestart}>
            Start again
          </button>
        </>
      ) : (
        <>
          Library re-embedded with {label}
          {run.finishedAt ? `, ${ago(run.finishedAt)}` : ""}.
        </>
      )}
    </p>
  );
}

export function AdminPage({ api }: { api: Api }) {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => setSettings(await api.aiSettings()), [api]);
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);
  // While the library is re-embedded, show its progress.
  const running = settings?.reembed?.running ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load().catch(() => {}), 5_000);
    return () => clearInterval(timer);
  }, [running, load]);

  const [restartError, setRestartError] = useState<string | null>(null);
  if (!settings)
    return (
      <div className="admin-page">
        <PageHeader title="Admin" />
        {error ? (
          <Failure
            message={error}
            onRetry={() => {
              setError(null);
              load().catch((e: Error) => setError(e.message));
            }}
          />
        ) : (
          <Loading />
        )}
      </div>
    );
  return (
    <div className="admin-page">
      <PageHeader title="Admin" />
      <p className="muted settings-intro">
        Which model each AI feature uses, for every account. A change is in use within seconds, no
        deploy needed. Every call still goes through AI Gateway, which holds the provider keys and
        meters it.
      </p>
      <p role="note" className="settings-intro">
        This page is moving to the admin portal, a separate site that asks for your passkey each
        time. Everything here is there too, with the members and a log of what admins did.{" "}
        <a href={config.adminUrl}>Open the admin portal</a>
      </p>
      <div className="workload-rows">
        {settings.workloads.map((state) => (
          <div key={state.workload}>
            <FeatureSection
              state={state}
              settings={settings}
              onSave={async (setting) =>
                setSettings(await api.setAiSetting(state.workload, setting))
              }
              onReset={async () => setSettings(await api.resetAiSetting(state.workload))}
            />
            {state.workload === "websearch" ? <TryWebSearch api={api} /> : null}
            {state.workload === "embed" ? (
              <>
                <ReembedStatus
                  settings={settings}
                  onRestart={() => {
                    // Said beside the re-embed, with the page still shown (#274).
                    setRestartError(null);
                    void api
                      .restartReembed()
                      .then(setSettings)
                      .catch((e: Error) => setRestartError(e.message));
                  }}
                />
                {restartError ? <p role="alert">{restartError}</p> : null}
              </>
            ) : null}
          </div>
        ))}
      </div>
      <Invites api={api} />
      <BackgroundJobs api={api} />
    </div>
  );
}

function inviteState(invite: Invite, at: number): string {
  if (invite.usedAt !== null) return `Used by ${invite.usedBy ?? "a deleted account"}`;
  if (invite.revoked) return "Withdrawn";
  if (invite.expiresAt <= at) return "Expired";
  return `Open until ${day(invite.expiresAt)}`;
}

/**
 * Invites (decision 241): an admin makes a one-time link for a new account. The link is shown
 * once, right after it is made; only its hash is stored.
 */
export function Invites({ api }: { api: Api }) {
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [note, setNote] = useState("");
  const [days, setDays] = useState(7);
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(
    () =>
      api
        .invites()
        .then((list) => setInvites(list.invites))
        .catch((e: Error) => setError(e.message)),
    [api],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setCreated(await api.createInvite({ note: note.trim() || undefined, days }));
      setNote("");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setError(null);
    try {
      await api.revokeInvite(id);
      if (created?.invite.id === id) setCreated(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const at = Date.now();
  return (
    <section aria-label="Invites" className="settings-section">
      <h2>Invites</h2>
      <p className="muted">
        <small>
          A one-time link that lets one person create an account with a passkey. Send it yourself;
          it is shown only once.
        </small>
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <label>
          For (optional)
          <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </label>
        <label>
          Days valid
          <input
            type="number"
            min={1}
            max={30}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          disabled={busy || days < 1 || days > 30}
          onClick={() => void create()}
        >
          Create invite
        </button>
      </div>
      {created ? (
        <div role="status" style={{ marginTop: 12 }}>
          <p style={{ margin: "0 0 4px" }}>
            Copy this link now; it will not be shown again. It works once and expires{" "}
            {exact(created.invite.expiresAt)}.
          </p>
          <code data-testid="invite-link" style={{ wordBreak: "break-all" }}>
            {created.link}
          </code>{" "}
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(created.link ?? "")
                .then(() => setCopied(true))
                .catch(() => {})
            }
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {invites && invites.length > 0 ? (
        <ul className="invite-rows">
          {invites.map((invite) => (
            <li key={invite.id} className="invite-row">
              <span className="grow">
                {invite.note ?? "No note"} · {inviteState(invite, at)}
              </span>
              {invite.usedAt === null && !invite.revoked && invite.expiresAt > at ? (
                <button
                  type="button"
                  className="quiet-action"
                  onClick={() => void revoke(invite.id)}
                >
                  Withdraw
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
