/**
 * Your data, a part of Membership (milestone 20): everything the library keeps, to take away
 * (decision 965; docs/accounts.md). The API answers the archives the library makes; each is a
 * plain link, so the browser's own download keeps it, however large it is.
 */
import { DOWNLOAD_REFUSALS, type DownloadRefusal, type ExportPart } from "@library/schema";
import { useEffect, useState } from "react";
import type { Api } from "./api";
import { formatBytes } from "./offline";

/** What is in one archive, and its number among those of its kind when there are more. */
export function partLabel(part: ExportPart, parts: ExportPart[]): { name: string; what: string } {
  const alike = parts.filter((p) => p.kind === part.kind);
  const place = alike.length > 1 ? `${alike.indexOf(part) + 1} of ${alike.length}` : null;
  if (part.kind === "data")
    return { name: "Data", what: "Your pages and drafts, and everything else kept about you" };
  if (part.kind === "items")
    return {
      name: place ? `Items ${place}` : "Items",
      what:
        part.count === 1
          ? "1 item with its text, highlights and notes"
          : `${part.count} items with their text, highlights and notes`,
    };
  const files = part.count === 1 ? "1 file" : `${part.count} files`;
  return {
    name: place ? `Files ${place}` : "Files",
    what: part.bytes === null ? files : `${files}, ${formatBytes(part.bytes)}`,
  };
}

const REFUSED: Record<DownloadRefusal, string> = {
  busy: "That was too many downloads in a short time. Wait a minute and try again.",
  gone: "That archive is not there any more. Show your archives again for a new list.",
};

/**
 * Why a download did not start. The link leaves the page, so the API sends the browser back here
 * with one of a fixed list of words in `?download=`.
 */
export function downloadRefused(search: string): string | null {
  const why = new URLSearchParams(search).get("download") as DownloadRefusal | null;
  return why && DOWNLOAD_REFUSALS.includes(why) ? REFUSED[why] : null;
}

/** Takes it out of the address once it was read, so that a reload does not say it again. */
function forgetRefusal() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("download")) return;
  url.searchParams.delete("download");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

export function DownloadSection({ api }: { api: Api }) {
  const [parts, setParts] = useState<ExportPart[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => downloadRefused(window.location.search));
  useEffect(forgetRefusal, []);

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
    <section
      aria-labelledby="download"
      id="download-section"
      className="settings-section own-heading"
    >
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
