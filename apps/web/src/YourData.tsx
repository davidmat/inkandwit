/**
 * Your data, a part of Membership (milestone 20): everything the library keeps, to take away
 * (decision 965; docs/accounts.md). The API answers the archives the library makes; each is a
 * plain link, so the browser's own download keeps it, however large it is.
 */
import type { ExportPart } from "@library/schema";
import { useState } from "react";
import type { Api } from "./api";
import { formatBytes } from "./offline";

const counted = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** What is in one archive, and its number among those of its kind when there are more. */
export function partLabel(part: ExportPart, parts: ExportPart[]): { name: string; what: string } {
  const alike = parts.filter((p) => p.kind === part.kind);
  const place = alike.length > 1 ? ` ${alike.indexOf(part) + 1} of ${alike.length}` : "";
  if (part.kind === "data")
    return { name: "Data", what: "Your pages and drafts, and everything else kept about you" };
  if (part.kind === "items")
    return {
      name: `Items${place}`,
      what: `${counted(part.count, "item")} with their text, highlights and notes`,
    };
  return {
    name: `Files${place}`,
    what: `${counted(part.count, "file")}${part.bytes === null ? "" : `, ${formatBytes(part.bytes)}`}`,
  };
}

export function DownloadSection({ api }: { api: Api }) {
  const [parts, setParts] = useState<ExportPart[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function prepare() {
    setBusy(true);
    setError(null);
    try {
      setParts((await api.exportPlan()).parts);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="download" id="download-section" className="settings-section">
      <h2 id="download">Download everything</h2>
      <p>
        Your whole library as ZIP archives: what you saved, your highlights, notes, pages and drafts
        as Markdown, everything else kept about you as JSON, and your files as they were saved.
      </p>
      {parts ? (
        <>
          <ul className="invitation-rows" aria-label="Your archives">
            {parts.map((part) => {
              const { name, what } = partLabel(part, parts);
              return (
                <li key={part.id} className="invitation-row">
                  <span className="grow">
                    {name}
                    <br />
                    <span className="muted">{what}</span>
                  </span>
                  <a className="quiet-action" href={api.exportUrl(part.id)} download>
                    Download<span className="visually-hidden"> {name}</span>
                  </a>
                </li>
              );
            })}
          </ul>
          <p className="muted">
            Unpack them into the same folder. The first one has a README that says what is where,
            and what is left out and why. A large archive takes a while, and what you save from now
            on is not in this list.
          </p>
        </>
      ) : (
        <p>
          <button type="button" disabled={busy} onClick={() => void prepare()}>
            {busy ? "Looking through your library…" : "Show my archives"}
          </button>
        </p>
      )}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
