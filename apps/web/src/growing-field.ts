/**
 * A field that is as tall as what is written in it (#388, #938), up to the height its own rule
 * allows: Chat's field, a draft's title and its text. The page is then the only thing that
 * scrolls.
 */
import { type RefObject, useLayoutEffect } from "react";

export function useGrowingField(field: RefObject<HTMLTextAreaElement | null>, value: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the words change.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    const grow = () => {
      const at = window.scrollY;
      const was = el.offsetHeight;
      el.style.height = "auto";
      // Where nothing is laid out (a test without a browser) the rule's own height stands.
      if (!el.scrollHeight) return;
      el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
      // Measured at its least height the field made the page shorter, which may have moved it.
      if (window.scrollY !== at) window.scrollTo({ top: at, behavior: "instant" });
      // A line added at the end of a long text goes under the window's edge: follow it there.
      const line = el.offsetHeight - was;
      const written = el === document.activeElement && el.selectionEnd === el.value.length;
      const under = el.getBoundingClientRect().bottom - window.innerHeight;
      if (written && line > 0 && under > 0 && under <= line)
        window.scrollBy({ top: under, behavior: "instant" });
    };
    grow();
    // A field's face may arrive after the first draw, and sets its words wider or narrower.
    void document.fonts?.ready.then(grow);
    window.addEventListener("resize", grow);
    return () => window.removeEventListener("resize", grow);
  }, [value]);
}
