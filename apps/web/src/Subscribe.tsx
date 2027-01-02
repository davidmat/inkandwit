import { heard } from "@library/i18n";
import type { ConnectorInfo, Source, SourceDiscovery } from "@library/schema";
import { type FormEvent, useId, useState } from "react";
import type { Api } from "./api";
import { Dialog, Failure, Loading, Said } from "./Layout";
import { Time } from "./when";

type Found = SourceDiscovery["sources"][number];

/**
 * The Subscribe dialog: a kind of source's form, from the connector's own description, so a new
 * kind needs no change here. Where the connector can look for sources at an address (`finds`), the
 * form's button looks first, and what was found is a list to choose from (decision 1010); an
 * address that is a source itself is subscribed to at once. Where nothing was found and the
 * connector can make a source of a page (`makes`), the form offers that, and what was made is
 * shown in the same list before it is subscribed to (decision 1012).
 */
export function SubscribeDialog({
  api,
  connectors,
  problem = null,
  onRetry,
  sources,
  onClose,
  onSubscribed,
  onShow,
}: {
  api: Api;
  connectors: ConnectorInfo[];
  /** Why the kinds of source could not be read, and the way to try again. */
  problem?: string | null;
  onRetry?: () => void;
  /** The subscriptions there are. */
  sources: Source[];
  onClose: () => void;
  /** After each successful press: the subscriptions changed. */
  onSubscribed: () => Promise<unknown>;
  /** Shows one source's list: the one just subscribed to, or the one there was (#915). */
  onShow: (sourceId: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [doing, setDoing] = useState<"looking" | "making" | "subscribing" | null>(null);
  const busy = doing !== null;
  const [error, setError] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<SourceDiscovery | null>(null);
  /** Whether the answer shown is of making a source, not of looking for one. */
  const [asMade, setAsMade] = useState(false);
  /** The found sources ticked, by their place in the list. */
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  /** The source at this address that was followed before. */
  const [already, setAlready] = useState<{ id: string; title: string } | null>(null);
  const [folder, setFolder] = useState("");
  const folderNames = useId();
  const connector = connectors.find((c) => c.kind === picked) ?? connectors[0];

  /** The form says something else now: what was found is no answer to it. */
  const change = (next: Record<string, string>) => {
    setValues(next);
    setDiscovery(null);
    setAsMade(false);
    setAlready(null);
    setError(null);
  };

  if (!connector)
    return (
      <Dialog title="Subscribe" onClose={onClose}>
        {problem ? (
          <Failure message={problem} {...(onRetry ? { onRetry } : {})} />
        ) : (
          <Loading rows={2} />
        )}
      </Dialog>
    );

  const found = discovery?.sources ?? [];
  const looking = connector.finds !== undefined && found.length === 0;
  const place = placeName(values, connector);
  /** Only a page that was read and names nothing: one that could not be read makes no feed. */
  const offersMaking =
    connector.makes !== undefined &&
    discovery !== null &&
    !found.length &&
    !discovery.problem &&
    !asMade;

  /** Subscribes to each in turn; one that is refused stops there, and keeps its place and tick. */
  async function follow(choices: { settings: Record<string, string>; at?: number }[]) {
    if (!connector) return;
    const known = new Map(sources.map((s) => [s.id, s]));
    const into = folder.trim();
    let followed = 0;
    let last: string | null = null;
    try {
      for (const { settings, at } of choices) {
        const source = await api.subscribe(connector.kind, settings);
        // The API answers the subscription there was: nothing changed, which is worth a word.
        if (known.has(source.id) && choices.length === 1) return follows(source.id, source.title);
        followed++;
        last = source.id;
        if (at === undefined) continue;
        setDiscovery(
          (now) =>
            now && {
              ...now,
              sources: now.sources.map((s, i) => (i === at ? { ...s, sourceId: source.id } : s)),
            },
        );
        setTicked((now) => new Set([...now].filter((i) => i !== at)));
        if (into) await api.updateSource(source.id, { folder: into });
      }
    } finally {
      // The page's own list shows what was added, also when a later one was refused.
      if (followed) await onSubscribed();
    }
    onClose();
    if (last && choices.length === 1) onShow(last);
  }

  /** Nothing to do: it was followed before. Its name is the owner's own, where it is known. */
  function follows(id: string, title: string | null) {
    const mine = sources.find((s) => s.id === id)?.title;
    setAlready({ id, title: mine ?? title ?? place });
  }

  async function run(what: "looking" | "making" | "subscribing", action: () => Promise<unknown>) {
    setDoing(what);
    setError(null);
    setAlready(null);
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
      if (itself?.sourceId) return follows(itself.sourceId, itself.title);
      if (itself) return follow([{ settings: itself.settings }]);
      show(answer, false);
    });
  }

  function show(answer: SourceDiscovery, wasMade: boolean) {
    // The first one not followed yet is what most people came for; the rest are a tick away.
    const first = answer.sources.findIndex((s) => s.sourceId === null);
    setTicked(new Set(first < 0 ? [] : [first]));
    setDiscovery(answer);
    setAsMade(wasMade);
  }

  function make() {
    if (!connector) return;
    void run("making", async () => show(await api.makeSource(connector.kind, values), true));
  }

  /** What the look or the making came to, in a sentence. */
  function outcome(): string {
    if (doing === "looking") return `Looking for ${connector?.finds}…`;
    if (doing === "making") return `Making a ${connector?.makes} of the page…`;
    if (already) return `You already follow this: ${already.title}.`;
    if (!discovery) return "";
    if (asMade)
      return found.length
        ? `A ${connector?.makes} was made of this page.`
        : (discovery.problem ?? `No ${connector?.makes} could be made.`);
    if (found.length) return `${found.length} found at ${place}.`;
    return `No ${connector?.finds} found at ${place}.${discovery.problem ? ` ${discovery.problem}` : ""}`;
  }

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
                  {heard(c.label)}
                </option>
              ))}
            </select>
          </label>
        )}
        <small>{heard(connector.description)}</small>
        {connector.fields.map((field) => (
          <label key={field.name}>
            {heard(field.label)}
            <input
              type="text"
              inputMode={field.type === "url" ? "url" : "text"}
              // An address is typed as it is: a phone's keyboard neither capitalises nor corrects it.
              {...(field.type === "url"
                ? { autoCapitalize: "none", autoCorrect: "off", spellCheck: false }
                : {})}
              required={field.required}
              readOnly={busy}
              placeholder={field.placeholder}
              value={values[field.name] ?? ""}
              onChange={(e) => change({ ...values, [field.name]: e.target.value })}
            />
            {field.help && <small>{heard(field.help)}</small>}
          </label>
        ))}
        {found.length ? (
          <fieldset className="choice-list found-sources" disabled={busy}>
            <legend>{asMade ? `Made from ${place}` : `Found at ${place}`}</legend>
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
        {found.length && ticked.size ? (
          <label>
            Folder
            <input
              type="text"
              maxLength={100}
              list={folderNames}
              readOnly={busy}
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
            <datalist id={folderNames}>
              {[...new Set(sources.flatMap((s) => s.folder ?? []))].sort().map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <small>Leave it empty for none.</small>
          </label>
        ) : null}
        {/* Always there, so a screen reader hears what the look came to. */}
        <p
          role="status"
          className={already || (discovery && !found.length) ? undefined : "visually-hidden"}
        >
          {outcome()}
        </p>
        {offersMaking ? (
          <small>
            A {connector.makes} can be made of a page that lists articles, such as a blog's front
            page. Everyone who asks for this page gets the same one, and the admin sees the page's
            address, not who asked.
          </small>
        ) : null}
        <Said message={error} />
        <div className="page-actions">
          {already ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onShow(already.id);
              }}
            >
              Show it
            </button>
          ) : null}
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
          {offersMaking ? (
            <button type="button" disabled={busy} onClick={make}>
              {doing === "making" ? "Making…" : `Make a ${connector.makes} from this page`}
            </button>
          ) : null}
          {/* A site that is down now may be up at the next check, and a source is checked again. */}
          {discovery?.problem && !found.length && !asMade ? (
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
