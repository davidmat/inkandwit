/**
 * Fair use (decisions 32 and 767): what a member's spend this month allows, against the allowance
 * the admin set for them. Below 80% of the allowance everything runs. From 80% the Librarian's own
 * initiatives wait (optional work, such as escalations, links and concept pages). From 100% work
 * on request waits too, and only the enrichment of new saves runs. From 200% that waits as well:
 * the account rests until the month turns or the admin raises the allowance. Saving, reading and
 * search by keyword never ask here.
 */
import type { Priority } from "./workloads.ts";

export const REDUCED_AT = 0.8;
export const ESSENTIAL_ONLY_AT = 1;
export const RESTING_AT = 2;

export type BudgetLevel = "normal" | "reduced" | "essential-only" | "resting";

/** The levels from the least to the most held back. */
const ORDER: BudgetLevel[] = ["normal", "reduced", "essential-only", "resting"];

/** The more held back of two levels. */
export function worse(a: BudgetLevel, b: BudgetLevel): BudgetLevel {
  return ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b;
}

export function budgetLevel(spentMicroEur: number, budgetMicroEur: number): BudgetLevel {
  // No allowance at all: nothing is spent for the account, not even on a new save.
  if (budgetMicroEur <= 0) return "resting";
  const share = spentMicroEur / budgetMicroEur;
  if (share >= RESTING_AT) return "resting";
  if (share >= ESSENTIAL_ONLY_AT) return "essential-only";
  if (share >= REDUCED_AT) return "reduced";
  return "normal";
}

export function admits(level: BudgetLevel, priority: Priority): boolean {
  if (priority === "essential") return level !== "resting";
  if (priority === "standard") return level === "normal" || level === "reduced";
  return level === "normal";
}

/** The first moment of the calendar month (UTC) after the one `at` falls in. */
export function nextMonthStart(at: number): number {
  const date = new Date(at);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

/** The first moment of the calendar month (UTC) that `at` falls in: budgets reset monthly. */
export function monthStart(at: number): number {
  const date = new Date(at);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}
