/**
 * Runs something a member asked for and says it when it did not work (#868, decisions 827 and
 * 907): in a notice, for an action on a page, or here, for a form that draws the sentence beside
 * itself. One hook, so that every page clears the last failure first and none rejects unseen.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { closeNotice, notify } from "./notify";

export type Action = {
  /** Runs it. Answers whether it worked, for what should only follow then. */
  run: (action: () => unknown) => Promise<boolean>;
  /** While one runs, so that its button can wait. */
  busy: boolean;
  /** Why the last one failed, with `say: "here"`; null with "notice", which says it itself. */
  failed: string | null;
  /** Says a failure that came from elsewhere in the same place, or takes it away. */
  fail: (message: string | null) => void;
};

/**
 * `name` names the page's notice: a later failure takes its place, and an action that works
 * takes it away, so a page never piles them up.
 */
export function useAction({
  say = "notice",
  name = "action-failed",
}: {
  say?: "notice" | "here";
  name?: string;
} = {}): Action {
  const [failed, setFailed] = useState<string | null>(null);
  const [running, setRunning] = useState(0);
  const notice = useRef<number | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const fail = useCallback(
    (message: string | null) => {
      if (say === "here") {
        setFailed(message);
        return;
      }
      if (notice.current !== null) closeNotice(notice.current);
      notice.current = message === null ? null : notify({ text: message, stays: true, name });
    },
    [say, name],
  );

  const run = useCallback(
    async (action: () => unknown) => {
      fail(null);
      setRunning((n) => n + 1);
      try {
        await action();
        return true;
      } catch (e) {
        // A form that is gone has nowhere to say it: then it is said where the page can.
        if (say === "here" && !live.current)
          notify({ text: (e as Error).message, stays: true, name });
        else fail((e as Error).message);
        return false;
      } finally {
        setRunning((n) => n - 1);
      }
    },
    [say, name, fail],
  );

  return { run, busy: running > 0, failed, fail };
}
