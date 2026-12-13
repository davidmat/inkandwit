/**
 * Sharing out (epic #131 part 5, decision 488): the browser's share sheet where it has one, and
 * the clipboard elsewhere.
 */

export type Shared = "shared" | "copied" | "cancelled";

export async function shareOut(data: {
  title?: string;
  text?: string;
  url?: string;
}): Promise<Shared> {
  const nav = navigator as Navigator & {
    share?: (data: ShareData) => Promise<void>;
    canShare?: (data: ShareData) => boolean;
  };
  if (nav.share && (!nav.canShare || nav.canShare(data))) {
    try {
      await nav.share(data);
      return "shared";
    } catch (error) {
      if ((error as Error).name === "AbortError") return "cancelled";
      // Not allowed here (no user gesture, a policy): copy instead.
    }
  }
  await navigator.clipboard.writeText(data.url ?? data.text ?? data.title ?? "");
  return "copied";
}
