/** What the Librarian's tools answer with, and the reason every change asks for. */

import { str } from "@earendil-works/pi-schema";
import type { ActionResult } from "../librarian";

export type Output = { output: { type: "text"; text: string }[]; isError?: boolean };
export const text = (value: unknown, isError = false): Output => ({
  output: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError ? { isError } : {}),
});
export const acted = (result: ActionResult): Output =>
  "ok" in result ? text(`Done: ${result.summary}.`) : text(`Not done: ${result.error}.`, true);

export const reasonField = str({
  description: "Why, in one or two sentences the owner will read in the activity log.",
  minLength: 3,
  maxLength: 600,
});
