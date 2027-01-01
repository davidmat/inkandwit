/**
 * Whether a key press belongs to what has the focus and not to a shortcut of the page: a field,
 * a menu or a dialog, a player (its own keys move it), a word still being composed with an input
 * method, or a press the browser or another handler takes (a modifier is down).
 */
export function typing(event: KeyboardEvent): boolean {
  const target = event.target;
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.defaultPrevented ||
    event.isComposing ||
    (target instanceof HTMLElement && target.isContentEditable) ||
    (target instanceof Element &&
      !!target.closest(
        "input, textarea, select, video, audio, iframe, [contenteditable]:not([contenteditable='false']), [role='dialog'], .menu-items",
      ))
  );
}

/** Whether a key press may be a shortcut of the page. */
export const forPage = (event: KeyboardEvent): boolean => !typing(event);
