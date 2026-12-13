/**
 * The cross-fade between screens (epic #131, part 1; decision 522). The router starts a view
 * transition of type `screen` when the path changes; `riso.css` fades only the main pane, in
 * 150 ms. Nothing moves on the first screen, on a change of search or hash alone, or with
 * "reduce motion". Browsers without view transition types fall back to the router's plain
 * transition, which the same CSS keeps to 150 ms and turns off under "reduce motion".
 */
export function screenTransition(change: {
  fromLocation?: { pathname: string };
  pathChanged: boolean;
}): string[] | false {
  if (!change.fromLocation || !change.pathChanged) return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  return ["screen"];
}
