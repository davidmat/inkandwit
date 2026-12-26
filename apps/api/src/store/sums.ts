/**
 * The sum the mover compares a table by in the database and in a member's store (decision 1158,
 * `moves.ts`). It is in a file of its own because the store's class reads it too.
 */

/** A sum over rows that does not depend on their order: the rows' own sums, added. */
export interface Sum {
  count: number;
  sum: string;
}

const MASK = (1n << 64n) - 1n;

/** A row as text: its columns by name, a blob as its bytes. */
function rowText(row: Record<string, unknown>): string {
  const names = Object.keys(row).sort();
  return JSON.stringify(
    names.map((name) => {
      const value = row[name];
      if (value instanceof ArrayBuffer) return { b: Array.from(new Uint8Array(value)) };
      if (ArrayBuffer.isView(value))
        return { b: Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
      // D1 answers a blob as an array of numbers.
      if (Array.isArray(value)) return { b: value };
      return value;
    }),
  );
}

/** 64 bits of a text (FNV-1a), as a number that is added to the others. */
function hashOf(text: string): bigint {
  let hash = 0xcbf29ce484222325n;
  // Two 32-bit halves, since a multiplication of big numbers for every character is slow.
  let low = Number(hash & 0xffffffffn);
  let high = Number(hash >> 32n);
  for (let i = 0; i < text.length; i++) {
    low ^= text.charCodeAt(i);
    // hash * 0x100000001b3, in halves.
    const lowTimes = (low >>> 0) * 0x1b3;
    const next = (high >>> 0) * 0x1b3 + ((low << 8) >>> 0) + Math.floor(lowTimes / 0x100000000);
    low = lowTimes >>> 0;
    high = next >>> 0;
  }
  hash = (BigInt(high >>> 0) << 32n) | BigInt(low >>> 0);
  return hash;
}

/** Adds rows to a sum. */
export function addRows(to: Sum, rows: Record<string, unknown>[]): Sum {
  let sum = BigInt(to.sum);
  for (const row of rows) sum = (sum + hashOf(rowText(row))) & MASK;
  return { count: to.count + rows.length, sum: sum.toString() };
}

export const NO_ROWS: Sum = { count: 0, sum: "0" };
