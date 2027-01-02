/**
 * What is typed between `/` and Search's own field (#880): the page takes a moment to come, and
 * until then the letters of a query are the app's shortcuts (`n` opens Add). They are caught here
 * and handed to the field. Nothing is caught for longer than a slow page takes.
 */
const LONGEST_MS = 3000;

let words = "";
let stop = () => {};

/** Search was asked for and is on its way. */
export function typeAhead() {
  stop();
  words = "";
  const onKey = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.key === "Backspace") words = words.slice(0, -1);
    else if (event.key.length === 1) words += event.key;
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("keydown", onKey, true);
  const timer = setTimeout(() => stop(), LONGEST_MS);
  stop = () => {
    window.removeEventListener("keydown", onKey, true);
    clearTimeout(timer);
    stop = () => {};
  };
}

/** What was typed meanwhile; the field takes the keys from here on. */
export function typedAhead(): string {
  stop();
  const typed = words;
  words = "";
  return typed;
}
