/** Whether a media query holds, kept current as the window or the pointer changes. */
import { useEffect, useState } from "react";

export function useMedia(media: string): boolean {
  const query = () => (typeof window.matchMedia === "function" ? window.matchMedia(media) : null);
  const [matches, setMatches] = useState(() => query()?.matches ?? false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the query is fixed.
  useEffect(() => {
    const list = query();
    if (!list) return;
    const change = () => setMatches(list.matches);
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, []);
  return matches;
}
