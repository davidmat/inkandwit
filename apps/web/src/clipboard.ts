import { notify } from "./notify";

/** Copies a text and says so, or says that the browser did not let it. */
export async function copyText(text: string, said: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify({ name: "copied", text: said });
  } catch {
    notify({ name: "copied", text: "Could not copy. Your browser did not allow it." });
  }
}
