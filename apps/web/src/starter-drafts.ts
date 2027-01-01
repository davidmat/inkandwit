/**
 * Starter drafts on their way (#935). A model writes one, which takes a while, so the Desk may be
 * left and opened again meanwhile. Who is there when it arrives is told; when nobody is, a notice
 * leads to it, and nobody is taken away from what they went on to.
 */
import type { Draft } from "@library/schema";
import type { Api } from "./api";
import { draftHref } from "./draft-words";
import { notify } from "./notify";

/** A pitch on the screen that waits for its draft. */
export interface Waiting {
  arrived(draft: Draft): void;
  failed(reason: string): void;
}

/** Each pitch whose draft is being written, with the card that waits for it, if one is shown. */
const writing = new Map<string, { here: Waiting | null }>();

export function requestStarter(api: Api, pitchId: string, here: Waiting) {
  if (writing.has(pitchId)) return;
  const work: { here: Waiting | null } = { here };
  writing.set(pitchId, work);
  const name = `starter-${pitchId}`;
  api
    .requestDraft(pitchId)
    .then(
      (draft) => {
        if (work.here) return work.here.arrived(draft);
        notify({
          name,
          text: "Your starter draft is ready.",
          stays: true,
          link: { label: "Open it", href: draftHref(draft.id) },
        });
      },
      (error: Error) => {
        if (work.here) return work.here.failed(error.message);
        notify({
          name,
          text: `Your starter draft was not written: ${error.message}`,
          stays: true,
          link: { label: "Open the Writing desk", href: "/desk" },
        });
      },
    )
    .finally(() => writing.delete(pitchId));
}

export const isBeingWritten = (pitchId: string) => writing.has(pitchId);

/** The pitch is on the screen from now on; the answer says it has gone. */
export function waitFor(pitchId: string, here: Waiting): () => void {
  const work = writing.get(pitchId);
  if (work) work.here = here;
  return () => {
    const now = writing.get(pitchId);
    if (now) now.here = null;
  };
}
