/**
 * The index is a full-text table: it finds words, and a row by its number, and reads every row
 * whole for anything else. So each entry has a row in `search_entries` with that number, every
 * change of the index is made here or in `search.ts`, and each finds its rows through that table
 * (#830, decision 1518). `where` is a condition on it, which names the member.
 *
 * The row found is asked whose it is too: the release before this one takes entries out without
 * their number, and the index gives the highest number out again, to another thing's entry.
 */
export const entriesWhere = (where: string) =>
  `rowid IN (SELECT entry FROM search_entries WHERE ${where})
   AND EXISTS (SELECT 1 FROM search_entries e WHERE e.entry = search_index.rowid
     AND e.user_id = search_index.user_id AND e.kind = search_index.kind
     AND e.target_id = search_index.target_id)`;

/** The statements that take entries out of the index, in their order, as text. */
export const unindexSql = (where: string): [string, string] => [
  `DELETE FROM search_index WHERE ${entriesWhere(where)}`,
  `DELETE FROM search_entries WHERE ${where}`,
];
