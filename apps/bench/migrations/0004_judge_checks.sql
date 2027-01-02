-- What a judge caught of the faults planted for it (#1050), once for each judge, version of its
-- rubric and pairs, and workload: a run asks only when there is no row.
CREATE TABLE judge_checks (
  judge_model TEXT NOT NULL,
  version TEXT NOT NULL,
  workload TEXT NOT NULL,
  planted INTEGER NOT NULL,
  caught INTEGER NOT NULL,
  missed TEXT NOT NULL,                -- JSON: the ids of the pairs it did not mark lower
  run_id TEXT NOT NULL,                -- the run that asked, and paid
  created_at INTEGER NOT NULL,
  PRIMARY KEY (judge_model, version, workload)
);
