/**
 * What was written in Chat's field and not sent (#923): kept for as long as the tab is open, so a
 * look at an item and back costs no words. Signing out forgets it.
 */
const PREFIX = "chat.unsent.";

export function unsentWords(user: string): string {
  try {
    return sessionStorage.getItem(PREFIX + user) ?? "";
  } catch {
    return "";
  }
}

export function keepUnsentWords(user: string, words: string) {
  try {
    if (words) sessionStorage.setItem(PREFIX + user, words);
    else sessionStorage.removeItem(PREFIX + user);
  } catch {
    // A browser that keeps nothing: the words are in the field, and only there.
  }
}
