import { type ItemReport, REPORT_DAYS, REPORT_NOTE_MAX } from "@library/schema";
import { type FormEvent, useState } from "react";
import type { Api } from "./api";
import { Dialog } from "./Layout";
import { dayInWords } from "./when";

/**
 * Report a problem (decisions 763 and 847). The admin sees nothing of a library, so a page that
 * was read badly, or not at all, cannot be looked at until its member shares it: this page alone,
 * for thirty days. The dialog says what is shared before anything is, and takes a few words on
 * what is wrong.
 */
export function ReportDialog({
  api,
  itemId,
  onShared,
  onClose,
}: {
  api: Api;
  itemId: string;
  onShared: (report: ItemReport) => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onShared(await api.reportItem(itemId, note.trim()));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Dialog title="Report a problem" onClose={onClose}>
      <form className="stack-form" onSubmit={submit}>
        <p>
          This shares this one page with the admin for {REPORT_DAYS} days, so that the problem can
          be looked at: its address, the copy that was saved, the text read from it and where
          reading it went wrong. Nothing else in your library is shared, and you can stop sharing at
          any time.
        </p>
        <label>
          What is wrong? (optional)
          <textarea
            rows={3}
            maxLength={REPORT_NOTE_MAX}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {error ? <p role="alert">{error}</p> : null}
        <div className="page-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Share with the admin
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * The line a shared page carries for as long as it is shared: until when, whether the admin has
 * opened it, and the way to stop. Where it is, the member is never unsure who can see the page.
 * Both days are at most thirty days from today, so neither names its year.
 */
export function SharedLine({ report, onStop }: { report: ItemReport; onStop: () => void }) {
  return (
    <p className="shared-line">
      <span>
        Shared with the admin until{" "}
        <time dateTime={new Date(report.until).toISOString()}>
          {dayInWords(report.until, { near: true })}
        </time>
        .{" "}
        {report.openedAt === null ? (
          "The admin has not opened it yet."
        ) : (
          <>
            The admin first opened it on{" "}
            <time dateTime={new Date(report.openedAt).toISOString()}>
              {dayInWords(report.openedAt, { near: true })}
            </time>
            .
          </>
        )}
      </span>
      <button type="button" className="small" onClick={onStop}>
        Stop sharing
      </button>
    </p>
  );
}
