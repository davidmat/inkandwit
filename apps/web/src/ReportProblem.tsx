import { heard } from "@library/i18n";
import {
  type ItemReport,
  type ItemReportAnswer,
  REPORT_ANSWER_WORDS,
  REPORT_DAYS,
  REPORT_NOTE_MAX,
} from "@library/schema";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { Dialog } from "./Layout";
import { notify } from "./notify";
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
        {heard(REPORT_ANSWER_WORDS[answered.answer])} Answered <Time at={answered.answeredAt} />
        {"; the page is no longer shared."}
      </p>
      {answered.words ? <p className="admin-words">“{answered.words}”</p> : null}
    </div>
  );
}

/**
 * Whether an item is shared with the admin, what the admin answered to its last share, and the moves that change it. Asked beside the page,
 * and never in its way: a page read offline shows no line, since the answer is not kept on the
 * device.
 */
export function useItemReport(api: Api, itemId: string, fail: (e: unknown) => void) {
  const [report, setReport] = useState<ItemReport | null>(null);
  const [answered, setAnswered] = useState<ItemReportAnswer | null>(null);
  const [reporting, setReporting] = useState(false);
  // The item on the page, and none once it was left: an Undo pressed later changes nothing here.
  const showing = useRef<string | null>(null);
  useEffect(() => {
    showing.current = itemId;
    setReport(null);
    setAnswered(null);
    setReporting(false);
    api.itemReport(itemId).then(
      (state) => {
        if (showing.current !== itemId) return;
        setReport(state.report);
        setAnswered(state.answered);
      },
      () => {},
    );
    return () => {
      showing.current = null;
    };
  }, [api, itemId]);

  /** The page was shared: say so, with the way to take it back from wherever the notice is read. */
  function onShared(made: ItemReport) {
    setReport(made);
    setAnswered(null);
    setReporting(false);
    notify({
      name: `report:${itemId}`,
      text: `Shared with the admin for ${REPORT_DAYS} days.`,
      action: {
        label: "Undo",
        run: async () => {
          await api.stopItemReport(itemId);
          if (showing.current === itemId) setReport(null);
        },
      },
    });
  }

  async function stop() {
    try {
      await api.stopItemReport(itemId);
      setReport(null);
      notify({ name: `report:${itemId}`, text: "No longer shared with the admin." });
    } catch (e) {
      fail(e);
    }
  }

  return { report, answered, reporting, setReporting, onShared, stop };
}
