/**
 * The keeper's internal API (apps/keeper, docs/backups.md), which the API Worker reaches through a
 * Service Binding and hands to the admin portal. Counts and the program's own names, and nothing
 * of a library.
 */

/** When something counts as wrong: hours since the last good one, and errors in an hour. */
export const KEEPER_LATE = {
  /** The API's steps run every 15 minutes. */
  schedule: 0.75,
  /** Ticks of the schedule, in number, that brought no good run of a step (two hours). */
  stepTicks: 8,
  backup: 36,
  restoreTest: 9 * 24,
  errors: 25,
  /** For how many hours such an hour counts: the Watch looks hours apart (decision 1090). */
  errorsFor: 24,
  /** One save that failed through a fault of ours is enough, for this many hours. */
  saves: 24,
  /** This many of the Librarian's and the Publicist's runs that failed through a fault of ours... */
  runs: 5,
  /** ...within this many hours. */
  runsWithin: 24,
  /** For how many hours a member's store that failed counts. */
  stores: 24,
  /** Blocks of ten minutes in them with a failure that are too many: one that passed is none. */
  storeFailures: 3,
  /** The library's lost files: as long as the backup keeps their copies. */
  files: 28 * 24,
} as const;

/** When something that waits for the admin counts as waiting too long, in days. */
export const KEEPER_WAITS = {
  /** Before the day a request about personal data is due. */
  dataRequest: 7,
  /** Since a page was shared that no admin has opened. */
  sharedPage: 3,
  /** Since an invitation was asked for. */
  inviteRequest: 7,
} as const;

/** What can be wrong, as a word. `step` names a step of the schedule. */
export const TROUBLES = [
  "database",
  "schedule",
  "step",
  "backup",
  "restore-test",
  "errors",
  "letters",
  "saves",
  "runs",
  "made-feeds",
  "stores",
  "files",
  "data-request",
  "shared-page",
  "invite-request",
] as const;
/** Those of them that wait for the admin and are no fault of the app (#761). */
export const WAITING: readonly (typeof TROUBLES)[number][] = [
  "data-request",
  "shared-page",
  "invite-request",
];
export interface Trouble {
  what: (typeof TROUBLES)[number];
  step?: string;
}

/** Errors nobody caught that are alike, over the last seven days. */
export interface FaultCount {
  worker: string;
  /** What ran, such as `GET /items/:value` or `queue`. */
  place: string;
  /** The error's class, or how the run ended. */
  kind: string;
  /** The function and line it came from; empty when not known. */
  frame: string;
  count: number;
  /** Of these, in the last 24 hours. */
  today: number;
  firstAt: number;
  lastAt: number;
}

export interface KeptBackup {
  id: string;
  startedAt: number;
  finishedAt: number | null;
  rows: number;
  bytes: number;
  /** Files copied, new or changed since the backup before. */
  files: number;
  filesBytes: number;
  /** Files the library no longer had, whose copies are kept 28 days more. */
  filesGone: number;
  /** Of these, the ones a row of a library still named: they were lost, not deleted. */
  filesLost: number;
  error: string | null;
}

export interface KeptRestore {
  id: string;
  kind: "test" | "member" | "database" | "files" | "register";
  backup: string | null;
  startedAt: number;
  finishedAt: number | null;
  rows: number;
  skipped: number;
  files: number;
  /** Why it failed, or what one that ended (`finishedAt` set, rows counted) still has to say. */
  error: string | null;
}

export interface KeeperHealth {
  troubles: Trouble[];
  faults: FaultCount[];
  /** The newest seven of each. */
  backups: KeptBackup[];
  restores: KeptRestore[];
}

export interface KeeperApi {
  health(): Promise<KeeperHealth>;
}
