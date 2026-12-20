/**
 * The one line a member sees while the Librarian rests (decision 840): a date, and what goes on.
 * No amount, no share and no setting, which are the admin's to see. The month turns in UTC.
 */
export function restingLine(until: number): string {
  const day = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(until);
  return `The Librarian is resting until ${day}. Saving, reading and search go on as always.`;
}
