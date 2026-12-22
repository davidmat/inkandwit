import type { ConnectorInfo, SourceDiscovery } from "@library/schema";
import { type FormEvent, useId, useState } from "react";
import type { Api } from "./api";
import { Dialog, Loading } from "./Layout";
import { Time } from "./when";

type Found = SourceDiscovery["sources"][number];

/**
 * The Subscribe dialog: a kind of source's form, from the connector's own description, so a new
 * kind needs no change here. Where the connector can look for sources at an address (`finds`), the
 * form's button looks first, and what was found is a list to choose from (decision 1010); an
 * address that is a source itself is subscribed to at once.
 */
export function SubscribeDialog({
  api,
  connectors,
  onClose,
  onSubscribed,
}: {
  api: Api;
  connectors: ConnectorInfo[];
  onClose: () => void;
  /** After each successful press: the subscriptions changed. */
  onSubscribed: () => Promise<unknown>;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [doing, setDoing] = useState<"looking" | "subscribing" | null>(null);
  const busy = doing !== null;
  const [error, setError] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<SourceDiscovery | null>(null);
  /** The found sources ticked, by their place in the list. */
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const connector = connectors.find((c) => c.kind === picked) ?? connectors[0];

  /** The form says something else now: what was found is no answer to it. */
  const change = (next: Record<string, string>) => {
    setValues(next);
    setDiscovery(null);
    setError(null);
  };

  if (!connector)
    return (
      <Dialog title="Subscribe" onClose={onClose}>
        <Loading rows={2} />
      </Dialog>
    );

  const found = discovery?.sources ?? [];
  const looking = connector.finds !== undefined && found.length === 0;

  /** Subscribes to each in turn; one that is refused stops there, and keeps its place and tick. */
  async function follow(choices: { settings: Record<string, string>; at?: number }[]) {
    if (!connector) return;
    let followed = 0;
    try {
      for (const { settings, at } of choices) {
        const source = await api.subscribe(connector.kind, settings);
        followed++;
        if (at === undefined) continue;
        setDiscovery(
          (now) =>
            now && {
              ...now,
              sources: now.sources.map((s, i) => (i === at ? { ...s, sourceId: source.id } : s)),
            },
        );
        setTicked((now) => new Set([...now].filter((i) => i !== at)));
      }
    } finally {
      // The page's own list shows what was added, also when a later one was refused.
      if (followed) await onSubscribed();
    }
    onClose();
  }

  async function run(what: "looking" | "subscribing", action: () => Promise<unknown>) {
    setDoing(what);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDoing(null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!connector || busy) return;
    void run(looking ? "looking" : "subscribing", async () => {
      if (!looking)
        return follow(
          found.length
            ? found.flatMap((s, at) => (ticked.has(at) ? [{ settings: s.settings, at }] : []))
            : [{ settings: values }],
        );
      const answer = await api.discoverSources(connector.kind, values);
      const itself = answer.sources.find((s) => s.self);
      if (itself) return follow([{ settings: itself.settings }]);
      // The first one not followed yet is what most people came for; the rest are a tick away.
      const first = answer.sources.findIndex((s) => s.sourceId === null);
      setTicked(new Set(first < 0 ? [] : [first]));
      setDiscovery(answer);
    });
  }

  const place = placeName(values, connector);
  return (
    <Dialog title="Subscribe" onClose={onClose}>
      <form onSubmit={submit} aria-label="Subscribe" className="stack-form">
        {connectors.length > 1 && (
          <label>
            Kind{" "}
            <select
              value={connector.kind}
              disabled={busy}
              onChange={(e) => {
                setPicked(e.target.value);
                change({});
              }}
            >
              {connectors.map((c) => (
                <option key={c.kind} value={c.kind}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <small>{connector.description}</small>
        {connector.fields.map((field) => (
          <label key={field.name}>
            {field.label}
            <input
              type="text"
              inputMode={field.type === "url" ? "url" : "text"}
              required={field.required}
              readOnly={busy}
              placeholder={field.placeholder}
              value={values[field.name] ?? ""}
              onChange={(e) => change({ ...values, [field.name]: e.target.value })}
            />
            {field.help && <small>{field.help}</small>}
          </label>
        ))}
        {found.length ? (
          <fieldset className="choice-list found-sources" disabled={busy}>
            <legend>Found at {place}</legend>
            {found.map((source, at) => (
              <FoundSource
                key={JSON.stringify(source.settings)}
                source={source}
                ticked={ticked.has(at)}
                onTick={(on) =>
                  setTicked((now) => {
                    const next = new Set(now);
                    if (on) next.add(at);
                    else next.delete(at);
                    return next;
                  })
                }
              />
            ))}
          </fieldset>
        ) : null}
        {/* Always there, so a screen reader hears what the look came to. */}
        <p role="status" className={discovery && !found.length ? undefined : "visually-hidden"}>
          {doing === "looking"
            ? `Looking for ${connector.finds}…`
            : discovery
              ? found.length
                ? `${found.length} found at ${place}.`
                : `No ${connector.finds} found at ${place}.${discovery.problem ? ` ${discovery.problem}` : ""}`
              : ""}
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="page-actions">
          <button
            type="submit"
            className="primary"
            disabled={busy || (found.length > 0 && ticked.size === 0)}
          >
            {looking
              ? doing === "looking"
                ? "Looking…"
                : `Find ${connector.finds}`
              : ticked.size > 1 && found.length
                ? `Subscribe to ${ticked.size}`
                : "Subscribe"}
          </button>
          {/* A site that is down now may be up at the next check, and a source is checked again. */}
          {discovery?.problem && !found.length ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run("subscribing", () => follow([{ settings: values }]))}
            >
              Subscribe anyway
            </button>
          ) : null}
        </div>
      </form>
    </Dialog>
  );
}

/** One source that was found: its name, where it is and what it holds, to tick. */
function FoundSource({
  source,
  ticked,
  onTick,
}: {
  source: Found;
  ticked: boolean;
  onTick: (on: boolean) => void;
}) {
  const id = useId();
  const followed = source.sourceId !== null;
  const address = Object.values(source.settings)[0] ?? "";
  return (
    <label>
      <input
        type="checkbox"
        checked={ticked}
        disabled={followed}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-about`}
        onChange={(e) => onTick(e.target.checked)}
      />
      <span className="found-source">
        <strong id={`${id}-name`}>{source.title ?? shortAddress(address)}</strong>
        <span id={`${id}-about`}>
          <small className="found-address">
            {[followed ? "Already subscribed" : null, source.detail, shortAddress(address)]
              .filter(Boolean)
              .join(" · ")}
          </small>
          {source.latest.map((entry, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list never changes, and two entries may share a title.
            <small key={i} className="found-entry">
              <span>{entry.title}</span>{" "}
              {entry.publishedAt === null ? null : <Time at={entry.publishedAt} />}
            </small>
          ))}
          {source.latest.length ? null : <small>Nothing in it yet.</small>}
        </span>
      </span>
    </label>
  );
}

/** An address without its scheme, `www.` or a trailing slash. */
function shortAddress(address: string): string {
  return address.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
}

/** Where the look was, by its host: the first address of the form. */
function placeName(values: Record<string, string>, connector: ConnectorInfo): string {
  const field = connector.fields.find((f) => f.type === "url");
  return shortAddress((field && values[field.name]?.trim()) || "this address").split(
    /[/?#]/,
  )[0] as string;
}
