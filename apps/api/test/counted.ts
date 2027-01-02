/** Hears which statements are prepared on the tests' database while a piece of work is done. */
import { vi } from "vitest";
import { testEnv } from "./helpers";

export function readCounting(which: RegExp): { read: string[]; end: () => void } {
  const read: string[] = [];
  const prepare = testEnv.DB.prepare.bind(testEnv.DB);
  const spy = vi.spyOn(testEnv.DB, "prepare").mockImplementation((sql: string) => {
    if (which.test(sql)) read.push(sql);
    return prepare(sql);
  });
  return { read, end: () => spy.mockRestore() };
}
