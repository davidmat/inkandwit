/**
 * The one place for notices (decision 827, #374): at the foot of the page, on the page's left
 * edge, and above the tab bar on a phone. A notice leaves after eight seconds, unless it says
 * that something went wrong; while the pointer is over the notices or the keyboard is in them,
 * none leaves. The box is the live region and is always there, also when it holds nothing, so a
 * screen reader reads each notice as it is put in (#863); the cards have no role. The shell draws this once, with the outbox's notice as its child.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useShortcuts } from "./keys";
import { closeNotice, NOTICE_MS, type Notice, newestAction, runNotice, useNotices } from "./notify";

export function Notices({ children }: { children?: ReactNode }) {
  const notices = useNotices();
  // Read or about to be pressed: nothing leaves under the pointer or the keyboard.
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const region = useRef<HTMLDivElement>(null);
  // A notice that goes takes its buttons with it, and a button is disabled while its action is
  // on its way: either way the keyboard leaves the notices without a blur, and a card that goes
  // from under a pointer that does not move sends no leave. Held for good, no later notice would
  // ever leave. So whenever the notices change, the document says where the two are.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the notices change.
  useEffect(() => {
    const here = region.current;
    if (!here?.contains(document.activeElement)) setFocused(false);
    if (!here?.matches(":hover")) setPointed(false);
  }, [notices]);
  const newest = newestAction();
  return (
    // The anchor is in the page's flow, so the notices, fixed to the window, keep its left edge.
    <div className="notices-anchor">
      <div
        ref={region}
        className="notices"
        role="status"
        // Each notice is read by itself, not all of them again when one comes.
        aria-atomic="false"
        aria-relevant="additions text"
        onPointerEnter={() => setPointed(true)}
        onPointerLeave={() => setPointed(false)}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
      >
        {children}
        {notices.map((notice) => (
          <NoticeCard
            key={notice.id}
            notice={notice}
            held={pointed || focused}
            shortcut={notice.id === newest?.id}
          />
        ))}
      </div>
    </div>
  );
}

function NoticeCard({
  notice,
  held,
  shortcut,
}: {
  notice: Notice;
  held: boolean;
  /** The shortcut `z` acts on this one. */
  shortcut: boolean;
}) {
  const { id, stays, busy } = notice;
  const keys = useShortcuts();
  useEffect(() => {
    if (stays || busy || held) return;
    const timer = setTimeout(() => closeNotice(id), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [id, stays, busy, held]);

  /** A notice that goes takes the keyboard's place with it: the page gets it back. */
  const then = (done: () => void | Promise<void>) => async () => {
    await done();
    if (document.activeElement === document.body)
      document.getElementById("content")?.focus({ preventScroll: true });
  };

  return (
    <div className="notice-card">
      <p>
        {notice.text}
        {notice.failed && notice.action ? (
          <>
            {" "}
            <strong>
              {notice.action.label} did not work: {notice.failed}
            </strong>
          </>
        ) : null}
      </p>
      {notice.action ? (
        <button
          type="button"
          className="small"
          disabled={busy}
          aria-keyshortcuts={shortcut && keys ? "z" : undefined}
          onClick={then(() => runNotice(id))}
        >
          {notice.action.label}
        </button>
      ) : null}
      {notice.link ? <a href={notice.link.href}>{notice.link.label}</a> : null}
      <button
        type="button"
        className="icon-button notice-close"
        aria-label="Close the notice"
        onClick={then(() => closeNotice(id))}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
