/**
 * The index is a full-text table: it finds words, and a row by its number, and reads every row
 * whole for anything else. So each entry has a row in `search_entries` with that number, every
 * change of the index is made here or in `search.ts`, and each finds its rows through that table (#830, decision
 * 1518). `where` is a condition on it, which names the member.
 */
export const entriesWhere = (where: string) =>
  `rowid IN (SELECT entry FROM search_entries WHERE ${where})`;

/** The statements that take entries out of the index, in their order, as text. */
export const unindexSql = (where: string): [string, string] => [
  `DELETE FROM search_index WHERE ${entriesWhere(where)}`,
  `DELETE FROM search_entries WHERE ${where}`,
];
