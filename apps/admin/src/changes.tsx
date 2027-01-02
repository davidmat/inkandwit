/**
 * What a record of the audit log says was changed, as words (#755): each value that differs, with
 * what it was and what it became. The stored record is behind it, for the values no words fit.
 */
import type { AuditEntry, OutsideReason } from "@library/schema";
import type { FC } from "hono/jsx";
import { OUTSIDE_REASON_WORDS } from "./words";
import { FIELD_WORDS } from "./written";

/** Names a record uses for a value that no form has. One in neither list is shown as it is. */
const LABELS: Record<string, string> = {
  state: "Account",
  removalAt: "Deleted on",
  expiresAt: "Runs out on",
  members: "Accounts",
  addressed: "Sent by e-mail",
  revoked: "Withdrawn",
  on: "On",
  open: "Open",
  paused: "Paused",
  model: "Model",
  input: "Price in",
  output: "Price out",
  reason: "Why",
  removed: "Removed",
  renamed: "Renamed",
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The values of a record by name, those of an object inside it under their own names. */
function values(record: unknown): Map<string, unknown> {
  const found = new Map<string, unknown>();
  if (!isObject(record)) return found;
  for (const [name, value] of Object.entries(record))
    if (isObject(value)) for (const [inner, its] of values(value)) found.set(inner, its);
    else found.set(name, value);
  return found;
}

function said(name: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "nothing";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number")
    return /At$/.test(name) ? new Date(value).toISOString().slice(0, 10) : String(value);
  if (typeof value !== "string") return JSON.stringify(value);
  return name === "reason" ? (OUTSIDE_REASON_WORDS[value as OutsideReason] ?? value) : value;
}

/** Each value that the change made different, as a line. */
export function changeLines(before: unknown, after: unknown): string[] {
  const was = values(before);
  const is = values(after);
  return [...new Set([...was.keys(), ...is.keys()])].flatMap((name) => {
    const [old, new_] = [said(name, was.get(name)), said(name, is.get(name))];
    if (old === new_) return [];
    const label = LABELS[name] ?? FIELD_WORDS[name] ?? name;
    return [was.has(name) ? `${label}: from ${old} to ${new_}` : `${label}: ${new_}`];
  });
}

export const Change: FC<{ entry: AuditEntry }> = ({ entry }) => {
  const stored = [
    ["Before", entry.before],
    ["After", entry.after],
  ].filter(([, value]) => value !== null && value !== undefined);
  if (!stored.length) return null;
  const lines = changeLines(entry.before, entry.after);
  return (
    <>
      {lines.map((line) => (
        <div>{line}</div>
      ))}
      <details class="stored">
        <summary>As it is stored</summary>
        {stored.map(([when, value]) => (
          <div class="change">
            {when as string}: {JSON.stringify(value)}
          </div>
        ))}
      </details>
    </>
  );
};
