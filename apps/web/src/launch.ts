/**
 * File handling (epic #131 part 5, decision 488): the installed desktop app is a handler of PDF
 * and EPUB files. A file opened with it arrives on the launch queue, possibly before the app has
 * drawn anything, so files are held until the shell takes them.
 */

interface LaunchParams {
  files?: readonly { getFile(): Promise<File> }[];
}

let held: File[] = [];
const listeners = new Set<(files: File[]) => void>();

function hand(files: File[]) {
  if (!files.length) return;
  if (listeners.size) for (const listener of listeners) listener(files);
  else held = [...held, ...files];
}

/** Takes files from the launch queue where the browser has one (Chrome and Edge, installed). */
export function watchLaunchQueue() {
  const queue = (window as { launchQueue?: { setConsumer(fn: (p: LaunchParams) => void): void } })
    .launchQueue;
  queue?.setConsumer((params) => {
    void Promise.all((params.files ?? []).map((handle) => handle.getFile())).then(hand, () => {});
  });
}

/** Calls `listener` with files the app was asked to open, held ones first; returns the undo. */
export function onLaunchedFiles(listener: (files: File[]) => void): () => void {
  listeners.add(listener);
  if (held.length) {
    const files = held;
    held = [];
    listener(files);
  }
  return () => listeners.delete(listener);
}
