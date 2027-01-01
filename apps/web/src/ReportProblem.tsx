import {
  type ItemReport,
  type ItemReportAnswer,
  REPORT_ANSWER_WORDS,
  REPORT_DAYS,
  REPORT_NOTE_MAX,
} from "@library/schema";
import { type FormEvent, useState } from "react";
import type { Api } from "./api";
import { Dialog } from "./Layout";
import { Time } from "./when";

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
 * The day it ends is a deadline and the opening an age, each said as everywhere else (decision
 * 831), with the exact moment behind it.
 */
export function SharedLine({ report, onStop }: { report: ItemReport; onStop: () => void }) {
  return (
    <p className="shared-line">
      <span>
        Shared with the admin until <Time at={report.until} say="day" />.{" "}
        {report.openedAt === null ? (
          "The admin has not opened it yet."
        ) : (
          <>
            The admin first opened it <Time at={report.openedAt} />.
          </>
        )}
      </span>
      <button type="button" className="small" onClick={onStop}>
        Stop sharing
      </button>
    </p>
  );
}

/**
 * What the admin answered to the page's last share (#758), in the place where the share was said
 * to be. The answer ended the share, so the line says that as well: nobody but the member sees the
 * page now.
 */
export function AnsweredLine({ answered }: { answered: ItemReportAnswer }) {
  return (
    <div className="shared-line answered">
      <p>
        {REPORT_ANSWER_WORDS[answered.answer]} Answered <Time at={answered.answeredAt} />; the page
        is no longer shared.
      </p>
      {answered.words ? <p className="admin-words">“{answered.words}”</p> : null}
    </div>
  );
}
