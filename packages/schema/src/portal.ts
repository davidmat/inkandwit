/**
 * The internal API between the admin portal and the API Worker (docs/admin-portal.md; decision
 * 762). The API Worker implements it as the `AdminService` entrypoint; the portal Worker reaches
 * it through a Service Binding, so it is never on the public internet. The portal holds no data:
 * even its sessions are kept by the API Worker, and every call but `signIn` names the session it
 * is made for, which the service checks against the admin role each time.
 *
 * Nothing here returns anything from a library: no title, address, site name, text or search word
 * (decision 763). A test puts a canary into a library and reads every answer for it.
 */
import { z } from "zod";
import type { FairUse, MemberLimits, SignUpSettings } from "./account";
import type { AiSettings, CreatedInvite, Invite, InviteList, WebSearchTrial } from "./admin";
import type { FeedPreview, FeedRecipe, ManagedFeed, ManagedFeedDetail } from "./feeds";
import type { JobRun, JobRuns, JobState } from "./jobs";
import type { KeeperHealth, Trouble } from "./keeper";
import {
  ANNOUNCEMENT_TITLE_MAX,
  ANNOUNCEMENT_WORDS_MAX,
  type Announcement,
  type DataRequest,
  type DataRequestKind,
  REPORT_ANSWER_MAX,
  ReportAnswer,
} from "./library";
import type { SharedFigures } from "./shared-work";

/** The admin a portal session belongs to. */
export interface PortalAdmin {
  id: string;
  name: string;
}

/**
 * What waits for an admin, for the menu beside every page: counts alone. Null where a count could
 * not be made, so that the page it is on still opens.
 */
export interface PortalWaiting {
  requests: number | null;
  reports: number | null;
  dataRequests: number | null;
  /** What the keeper finds wrong, and one more when work that failed waits for the admin. */
  health: number | null;
}
/** Who is at the portal, as every page asks, with what waits. */
export interface PortalVisit extends PortalAdmin {
  waiting: PortalWaiting;
}

/** A portal session, as `signIn` starts it. The token is the cookie's value, given this once. */
export interface PortalSession {
  token: string;
  admin: PortalAdmin;
  expiresAt: number;
}

/** The answer to a call whose session is unknown, over, or no longer an admin's. */
export interface Refused {
  refused: true;
}
export type Answer<T> = T | Refused;

export function isRefused(answer: unknown): answer is Refused {
  return typeof answer === "object" && answer !== null && (answer as Refused).refused === true;
}

/**
 * Why a change could not be made, which decides what the portal answers with: what it names is not
 * there (`missing`), it asks for something that cannot be (`refused`), things stand otherwise now
 * (`taken`), or a service it needs does not answer (`away`).
 */
export const REFUSAL_KINDS = ["missing", "refused", "taken", "away"] as const;
export type RefusalKind = (typeof REFUSAL_KINDS)[number];

/** A change that could not be made, in words for the admin. */
export interface Failed {
  error: string;
  kind: RefusalKind;
}

export function isFailed(answer: unknown): answer is Failed {
  return (
    typeof answer === "object" && answer !== null && typeof (answer as Failed).error === "string"
  );
}

/**
 * What an account is: open; paused (every door refuses it and nothing runs for it, the library
 * untouched); or leaving (paused, and deleted for good at a set time, until which that can be
 * undone).
 */
export const MEMBER_STATES = ["open", "paused", "leaving"] as const;
/** Days a removal can be undone before the account is deleted for good. */
export const REMOVAL_GRACE_DAYS = 30;
export type MemberState = (typeof MEMBER_STATES)[number];

/** What an admin can do to a member's account. */
export const MEMBER_CHANGES = ["pause", "resume", "remove", "restore"] as const;
export type MemberChange = (typeof MEMBER_CHANGES)[number];

/** A member, as the admin sees one: the account, never the library. */
export interface PortalMember {
  id: string;
  name: string;
  admin: boolean;
  state: MemberState;
  /** Who closed a paused or leaving account: the admin, or the member deleting their own. */
  closedBy: "admin" | "member" | null;
  /** When a leaving account is deleted. */
  removalAt: number | null;
  joinedAt: number;
  /** How many passkeys the account has. */
  passkeys: number;
  /** Whether a Google account signs in to it. Which one is the member's own business. */
  google: boolean;
  /** When a session of the account last began; null when none is live. */
  lastSignInAt: number | null;
  /** The account's address; null for an account made before one was asked for. */
  email: string | null;
  /** Whether the member has shown that the address is theirs. */
  emailVerified: boolean;
  /** Invitations the member can still send. */
  invitesLeft: number;
}

/**
 * What an account's spend this month allows (fair use, decision 840): everything; all but the
 * Librarian's own initiatives; only the summaries of new saves; nothing that costs.
 */
export const FAIR_USE_LEVELS = ["normal", "reduced", "essential-only", "resting"] as const;
export type FairUseLevel = (typeof FAIR_USE_LEVELS)[number];

/** A member's fair use this month, as the admin sees it: figures of the account only. */
export interface FairUseMember {
  id: string;
  name: string;
  /** What the member may use in a month, in euros. */
  allowanceEur: number;
  /** What model calls and X reads for the member cost so far this month. */
  spentEur: number;
  level: FairUseLevel;
  /**
   * What the account keeps in files, in bytes: the last measurement of the files themselves, with
   * the large files that came and the files deleted for good since. Null until it was measured.
   */
  storedBytes: number | null;
  /** When the files were last measured; null: never. */
  measuredAt: number | null;
  /** Whether that reached the limit, so a new large file waits (decision 870). */
  full: boolean;
}

/** The most accounts one answer of the members page lists. The portal pages through the rest. */
export const MEMBERS_PAGE = 100;

/**
 * Which accounts the members page lists (#751): every one, those in one state, those whose member
 * has not confirmed an address, or those with no session now.
 */
export const MEMBER_FILTERS = [
  "everyone",
  "open",
  "paused",
  "leaving",
  "unconfirmed",
  "no-session",
] as const;
export type MemberFilter = (typeof MEMBER_FILTERS)[number];
/** In which order: the oldest account first, by name, or the latest sign-in first. */
export const MEMBER_SORTS = ["joined", "name", "signed-in"] as const;
export type MemberSort = (typeof MEMBER_SORTS)[number];
export interface MembersFind {
  /** The beginning of a name or of an address, in any case. It is written nowhere. */
  text?: string;
  state?: MemberFilter;
  sort?: MemberSort;
}

/** A page of the accounts that were asked for, oldest first unless asked otherwise (#422, #751). */
export interface PortalMembers {
  /** How many accounts there are of those asked for, on every page together. */
  total: number;
  /** How many accounts there are in all. */
  everyone: number;
  /** How many accounts come before the first one listed here. */
  from: number;
  members: PortalMember[];
}

/** The most accounts one answer of fair use lists. The portal pages through the rest. */
export const FAIR_USE_PAGE = 500;

/**
 * Fair use for the admin: the settings, the month so far, and the accounts that are not leaving,
 * a page of them at a time: those held back first, then by the share of the allowance that is used.
 */
export interface PortalFairUse {
  settings: FairUse;
  /** The first moment of the month the figures are for, UTC. */
  monthStart: number;
  /** What everyone together spent this month, removed accounts included. */
  spentEur: number;
  /** Whether that reached the ceiling, so every account is held as at its whole allowance. */
  atCeiling: boolean;
  /** How many accounts are not leaving, or of them are held back when only those were asked for. */
  total: number;
  /** For how many accounts something waits now: work that costs, or a new large file. */
  held: number;
  /** How many accounts come before the first one listed here. */
  from: number;
  members: FairUseMember[];
}

/**
 * Statistics for the admin (criterion 18, decision 843): counts, sums and durations, one value a
 * day, from the daily roll-up. A figure's name is built from the app's own lists (a stage of the
 * pipeline, a kind of run, a workload, a background job), never from anything in a library.
 */
export const STAT_STAGES = [
  "snapshot",
  "extract",
  "transcribe",
  "enrich",
  "connect",
  "visual",
] as const;
export type StatStage = (typeof STAT_STAGES)[number];

/**
 * Why a stage of the pipeline failed, as the portal says it. A kind and never the error's own
 * words, which can hold the address of a saved page (decision 763).
 */
export const FAILURE_KINDS = [
  /** The site answered with a bot check instead of the page. */
  "blocked",
  /** The address is no public web page, or redirects to none. */
  "address",
  /** The page or the media is over a size or length limit. */
  "too-large",
  /** A stored file was missing or incomplete. */
  "file",
  /** There was nothing to work on: no text, no captions, nothing said. */
  "nothing",
  /** The page or the media could not be fetched. */
  "fetch",
  /** A model call failed or was refused. */
  "model",
  /** The member's library had no room for another file (decision 870). */
  "room",
  "other",
] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

/**
 * The figures of what the app read or asked by itself, or the admin had tried, which is booked to
 * no member and so is counted as it happens (decision 843): the API writes them and the portal's
 * page reads them.
 */
export const STAT_UPKEEP = {
  reads: "upkeep.x.reads",
  posts: "upkeep.x.posts",
  spend: "upkeep.x.spend",
  /** A model tried before it was set for a workload (#989), and what the trials cost. */
  trials: "upkeep.trials.calls",
  trialSpend: "upkeep.trials.spend",
  /** And its own model calls: new recipes for made feeds whose page changed (#1167). */
  recipes: "upkeep.recipe.calls",
  recipeSpend: "upkeep.recipe.spend",
} as const;

/**
 * How far the app is from the limits of what it runs on (docs/scaling.md, decision 991): figures
 * that are measured, not counted from rows, and written as they are measured. Each is one number
 * for everyone together: the size of the database's file and of the feeds Worker's, the vectors in the one index, and the
 * messages that wait in the queue (as last measured, and the most a measurement of the day found).
 */
export const STAT_CAPACITY = {
  database: "capacity.database.bytes",
  feeds: "capacity.feeds.bytes",
  vectors: "capacity.vectors",
  backlog: "capacity.queue.backlog",
  backlogPeak: "capacity.queue.peak",
} as const;

/**
 * What the libraries in stores of their own measure (decision 1155): each store tells the register
 * that it is there, the size of its SQLite, and whether that is past `CAPACITY_NEAR` of what one
 * store holds. The register adds them up, so it knows no store's size, only the sums.
 */
export const STAT_STORES = {
  stores: "stores",
  bytes: "stores.bytes",
  near: "stores.near",
} as const;

/**
 * The tables whose weight is measured once a day: the ones that grow with every item, entry, page
 * or run, and the record of the schedule's runs, which grows with time alone. A table's figures are its rows and the bytes of what its rows hold, without the indexes
 * and the pages' own overhead, which only the file's size shows.
 */
export const CAPACITY_TABLES = [
  "contents",
  "search",
  "changes",
  "pages",
  "page_revisions",
  "entries",
  "entry_contents",
  "activities",
  "chat_messages",
  "events",
  "usage",
  "job_runs",
] as const;
export type CapacityTable = (typeof CAPACITY_TABLES)[number];
/**
 * A table's figures. `weighed` is 1 on a day the table was weighed and is what tells that day
 * apart: a table that was emptied has rows and bytes of 0, and so does a day nothing was
 * written for, since an answer carries a number for every day.
 */
export function tableFigures(table: CapacityTable): {
  rows: string;
  bytes: string;
  weighed: string;
} {
  return {
    rows: `capacity.table.${table}.rows`,
    bytes: `capacity.table.${table}.bytes`,
    weighed: `capacity.table.${table}.weighed`,
  };
}

/**
 * What the platform allows, as its documentation said on 20 December 2026: a D1 database holds
 * 10 GB and is not made larger, one Vectorize index holds 20 million vectors and 50,000
 * namespaces, and every member's vectors are one namespace.
 */
export const CAPACITY_LIMITS = {
  databaseBytes: 10_000_000_000,
  /** One member's store, a SQLite Durable Object. */
  storeBytes: 10_000_000_000,
  vectors: 20_000_000,
  members: 50_000,
} as const;
/** The share of a limit from which the portal says so. */
export const CAPACITY_NEAR = 0.7;
/**
 * The database is said earlier: where a library lives has to be decided before half of it is
 * used, and built before it is at `CAPACITY_NEAR` (docs/scaling.md, issue 449).
 */
export const CAPACITY_DECIDE = 0.5;

/**
 * The outside services the app calls through its integrations gateway (criterion 16, decision
 * 844): reading posts from X, web search, page rendering in a browser, and the models that listen
 * to a recording or watch a video. Each has a switch, state and figures in the portal.
 */
export const INTEGRATIONS = [
  "x",
  "websearch",
  "rendering",
  "transcripts",
  "podcasts",
  "posts",
] as const;
export type Integration = (typeof INTEGRATIONS)[number];

/**
 * Why a call to a service failed, as the portal says it. A kind and never the error's own words,
 * which can hold an address or a query (decision 763).
 */
export const INTEGRATION_FAILURES = [
  /** The service answered that too much was asked (429). */
  "limited",
  /** The service refused the app's credentials or its right to ask (401, 403). */
  "refused",
  /** The service answered with an error of its own (500 and up). */
  "down",
  /** No answer came: the connection failed or timed out. */
  "unreachable",
  "other",
] as const;
export type IntegrationFailure = (typeof INTEGRATION_FAILURES)[number];

/**
 * The figures of a service's calls: how many were made, how many of them failed, and the time
 * they took together, in milliseconds. Counted as they happen, since a call leaves no row.
 */
export function integrationFigures(id: Integration): { calls: string; failed: string; ms: string } {
  return {
    calls: `integrations.${id}.calls`,
    failed: `integrations.${id}.failed`,
    ms: `integrations.${id}.ms`,
  };
}

/** Calls, the failed among them, and the time they took together. */
export interface IntegrationCalls {
  calls: number;
  failed: number;
  ms: number;
}

/** One service of the integrations gateway, for the portal. */
export interface PortalIntegration {
  id: Integration;
  /** Whether the admin has it on. A service is on until it is turned off. */
  on: boolean;
  /** Whether this environment has what the service needs to be called at all (X's token). */
  ready: boolean;
  /** When a call last succeeded, and when one last failed, with the kind of that failure. */
  lastOkAt: number | null;
  lastFailedAt: number | null;
  lastFailure: IntegrationFailure | null;
  /** Since when every call has failed; null when the latest call succeeded, or none was made. */
  failingSince: number | null;
  /** The calls of today (UTC) and of the last seven days, today included. */
  today: IntegrationCalls;
  week: IntegrationCalls;
  /** What the service allows in a day and how much of it is used, where it has such a number. */
  quota: { used: number; limit: number } | null;
}

/** The periods the Statistics page offers, in days, and the longest the roll-up is read for. */
export const STAT_PERIODS = [7, 30, 90] as const;
export const STAT_DAYS_MAX = 90;

export interface PortalStatistics {
  /** The first moment of each day shown, UTC, oldest first. The last one is today. */
  days: number[];
  /** Whether each day is over and its figures final. Today's are what was counted so far. */
  closed: boolean[];
  /** When the figures were last counted; null before the first roll-up. */
  rolledAt: number | null;
  /** One value a day for every figure counted in the period. A figure never counted is absent. */
  figures: Record<string, number[]>;
  /**
   * The period of the same length before this one (#766): each figure added up over its days, and
   * the members there were on its last day. Null unless every one of its days was counted whole.
   */
  before: { sums: Record<string, number>; members: number } | null;
  /**
   * What this calendar month has cost so far and the ceiling the admin set for a month, both in
   * millionths of a euro, for everyone together.
   */
  month: { spentMicroEur: number; ceilingMicroEur: number };
  /** Who comes back, whatever the period shown. Null when it could not be read. */
  groups: PortalGroups | null;
}

/** Weeks since they joined that a group is followed for (decision 1280). */
export const GROUP_WEEKS = 12;
/** A group of fewer members is not shown: its figures would be about one or two people. */
export const GROUP_SMALLEST = 5;
/** What members are followed for, week by week: any use, a question in Chat, an opened page. */
export const GROUP_USES = ["active", "librarian", "encyclopedia"] as const;
export type GroupUse = (typeof GROUP_USES)[number];
/** What a member reaches once: a save, a highlight, an Encyclopedia page, a question. */
export const GROUP_FIRSTS = ["save", "highlight", "page", "question"] as const;
export type GroupFirst = (typeof GROUP_FIRSTS)[number];

/** The members who joined in one month. */
export interface PortalGroup {
  /** The first moment of the month, UTC; 0 for every group together. */
  month: number;
  /** Everyone who joined, with those who left since. */
  members: number;
  /** Of these, whose account was deleted. */
  gone: number;
  /** One entry a week since they joined, the first week first. */
  weeks: ({
    /** Whose week it has come to. */
    members: number;
    /** Whether it is over for the whole group, those who are still to come to it included. */
    ended: boolean;
  } & Record<GroupUse, number>)[];
  firsts: Record<GroupFirst, number>;
}

export interface PortalGroups {
  /** With the months too small to show, when those hold enough members together. */
  everyone: PortalGroup | null;
  /** The newest first. */
  months: PortalGroup[];
  /** Months with too few members to show. */
  hidden: number;
  /** Members of these months in no figure, because their library is not in a store of its own. */
  elsewhere: number;
  /** This month so far, without the admin: who used the app, and what their calls cost. */
  cost: { members: number; microEur: number };
}

/**
 * Where an admin's action came from. `app` is the web app's admin page, which is gone (decision
 * 871): nothing writes it any more, and the records it left are never changed.
 */
export const AUDIT_VIAS = ["portal", "app", "bench"] as const;
export type AuditVia = (typeof AUDIT_VIAS)[number];

/** One record of the audit log. Records are only ever added. */
export interface AuditEntry {
  id: string;
  at: number;
  adminId: string;
  /** The admin's name as it was at the time. */
  adminName: string;
  via: AuditVia;
  /** Such as `model.set`, `invite.create`, `job.run`. */
  action: string;
  /** What it was done to: a workload, an invite's id, a job. */
  subject: string | null;
  /** The value before and after, as JSON values; null when there was none. */
  before: unknown;
  after: unknown;
  /**
   * The account the record is about, with its name as it is now: looked up when the log is read
   * and never stored (decision 800). `name` is null once the account is gone; null where the
   * record is about no account.
   */
  about: { id: string; name: string | null } | null;
}

/** Which records of the log are asked for (#755): each part narrows it further. */
export interface AuditFind {
  action?: string;
  /** An admin's id. */
  admin?: string;
  /** What it was done to: an account's id, a setting, a job. */
  subject?: string;
  /** From this moment on, and before this one. */
  from?: number;
  to?: number;
}

/**
 * A reading outside the portal (decisions 763 and 849): whoever runs the service can read what it
 * stores with Cloudflare's own tools, which no code here can see. The rule is that it is done for
 * one of these reasons only, and written into the audit log each time, by the admin's own hand.
 */
export const OUTSIDE_REASONS = ["legal", "security"] as const;
export type OutsideReason = (typeof OUTSIDE_REASONS)[number];
/** What was read that way: the database, or the files kept beside it. */
export const OUTSIDE_STORES = ["database", "files"] as const;
export type OutsideStore = (typeof OUTSIDE_STORES)[number];

export interface AuditPage {
  entries: AuditEntry[];
  /** Pass as `before` for the next, older page; null when this is the last. */
  next: string | null;
  /** Everyone who has a record in the log, to choose from. */
  admins: PortalAdmin[];
}

/**
 * One account, with all the portal knows of it (#752). What its member wrote is not here: a
 * report and a data request are named by their id and their times.
 */
export interface PortalMemberDetail {
  member: PortalMember;
  /** How it was made: by open sign-up, or with an invitation and whose, where that is known. */
  came: { by: "sign-up" } | { by: "invite"; from: { id: string; name: string } | null };
  /** Its use this month, which began at `monthStart`. */
  monthStart: number;
  fairUse: FairUseMember;
  /** Invitations it sent that were used or are still open. */
  invitesHeld: number;
  /** Where its library lives, and since when it is asked to move, while a move is under way. */
  library: { place: "shared" | "moving" | "own"; moveAskedAt: number | null };
  /** The pages it shares with the admin now. */
  reports: { id: string; createdAt: number; openedAt: number | null }[];
  /** What it asked about its data and waits for an answer. */
  dataRequests: {
    id: string;
    kind: DataRequestKind;
    createdAt: number;
    dueAt: number;
    overdue: boolean;
  }[];
  /** The latest of what admins did to it. */
  audit: AuditEntry[];
}

/** The most invites one answer lists. The portal pages through the rest. */
export const INVITES_PAGE = 100;
/** Which invites are listed: every one, or those in one state. */
export const INVITE_FILTERS = ["every", "open", "used", "expired", "withdrawn"] as const;
export type InviteFilter = (typeof INVITE_FILTERS)[number];
export interface PortalInvites extends InviteList {
  /** How many there are of those asked for, on every page together. */
  total: number;
  from: number;
}

/** The most addresses one form invites: each is a message, sent before the page answers. */
export const INVITES_AT_ONCE = 50;
/**
 * What became of one address of several: `sent`; `link`, when the mail service did not take the
 * message and the link is here, once; `known`, when it has an account or an open invite; `full`,
 * when the ceiling was reached first; or `wrong`, when it is no address.
 */
export interface InvitedAddress {
  address: string;
  outcome: "sent" | "link" | "known" | "full" | "wrong";
  link: string | null;
}

/** What became of the requests that were approved together. */
export interface RequestsApproved {
  invited: InvitedAddress[];
  /** Requests that were gone already. */
  gone: number;
}

/** Messages of one kind that the queue gave up on and the API keeps (decision 1082). */
export interface DeadLetters {
  /** The pipeline's stage, or `job` for a background job the admin asked for. */
  kind: string;
  count: number;
  /** Of these, the ones no longer tried again by themselves. */
  stuck: number;
  oldest: number;
  newest: number;
}

/** A request for an invitation that waits for the admin's answer. */
export interface InviteRequest {
  id: string;
  /** The address the request was made for. Nothing shows that its sender holds it. */
  email: string;
  /** The line its sender added about themself; null when they added none. */
  words: string | null;
  createdAt: number;
  /** When it is deleted unanswered. */
  expiresAt: number;
  /** What is already known of the address: an account has it, or an open invite was made for it. */
  known: "member" | "invited" | null;
}

/** The requests that wait, oldest first, and whether the form takes more. */
export interface InviteRequests {
  /** Whether the admin lets the form take requests. */
  open: boolean;
  waiting: InviteRequest[];
  /** The most that can wait at once: at this number the form takes none. */
  max: number;
}

/**
 * What a member asked about the data kept about them (decision 966). Its words were written to
 * the admin, so the portal shows them.
 */
export interface PortalDataRequest extends DataRequest {
  member: { id: string; name: string };
  /** It waits and its day has passed. */
  overdue: boolean;
}

/**
 * A page its member shared with the admin to have a problem looked at (Report a problem,
 * decisions 763 and 847). A report is the one thing of a library the portal shows, and only while
 * the share is open: thirty days, or until its member stops it or deletes the page.
 */
export interface PortalReport {
  id: string;
  /** The member who shared it. */
  member: { id: string; name: string };
  createdAt: number;
  /** When the share ends by itself. */
  until: number;
  /** When an admin first opened it; null while none has. */
  openedAt: number | null;
  /** What is wrong, in the member's words; empty when they wrote nothing. */
  note: string;
  /** The page's address, title and kind. */
  url: string;
  title: string | null;
  type: string;
  /** Where the page is in the pipeline: queued, extracting, ready or failed. */
  status: string;
}

/** A message to every member, as the admin writes it. */
export const AnnouncementInput = z.object({
  title: z.string().trim().min(1).max(ANNOUNCEMENT_TITLE_MAX),
  words: z.string().trim().min(1).max(ANNOUNCEMENT_WORDS_MAX),
});
/** The messages that went to every member and are still kept, newest first. */
export interface PortalAnnouncements {
  /** One that was taken back has no words left, and says when. */
  sent: (Announcement & { withdrawnAt: number | null })[];
  /** How many accounts there are to read the next one. */
  members: number;
  /** When another can go, or null when one can go now: one a day at most, those taken back aside. */
  nextAt: number | null;
}

/** What ends a share from the portal: a fixed answer for its member, and words with it or none. */
export const ReportDone = z.object({
  answer: ReportAnswer,
  words: z.string().trim().max(REPORT_ANSWER_MAX).default(""),
});

/** One stage of the pipeline for a reported page. */
export interface ReportStage {
  stage: string;
  status: string;
  attempts: number;
  /** The stage's error as it was written; it names the page, which the member shared. */
  error: string | null;
}

/** A report with what the admin needs to find the fault. */
export interface PortalReportDetail extends PortalReport {
  /** The page's own error, when saving it failed. Not named `error`: that is a call that failed. */
  itemError: string | null;
  stages: ReportStage[];
  /** The saved copy as it was taken: by whom, as what, how large. Null when none was kept. */
  copy: { method: "client" | "server"; contentType: string; size: number; savedAt: number } | null;
  /** How the text was read from the copy; null when no text was read. */
  extraction: { extractor: string; version: string; quality: number } | null;
  /** The text as the reader shows it, as plain text, cut at `REPORT_TEXT_MAX` characters. */
  text: string | null;
  textCut: boolean;
}

/** The most of a reported page's text the portal shows. */
export const REPORT_TEXT_MAX = 20_000;

/**
 * The largest saved copy the portal hands out. The copy crosses the binding whole, and one call
 * across it carries 32 MiB at most (Workers RPC), so the limit stays under that.
 */
export const REPORT_COPY_MAX = 25 * 1024 * 1024;

/** A reported page's saved copy, to download. */
export interface ReportCopy {
  contentType: string;
  bytes: ArrayBuffer;
}

/**
 * How many members used a version of the iPhone app on a day (decision 1392): `app.ios.1.0 (12)`.
 * An app from before it named itself is counted as `unnamed`. The app says its version itself, so a
 * day counts `most` names at most and the rest together as `other`: nobody fills the table with
 * versions that never were.
 */
export const APP_FIGURES = {
  prefix: "app.ios.",
  unnamed: "unnamed",
  other: "other",
  most: 30,
} as const;

/** The oldest version of the iPhone app served, as an admin types it. Nothing serves every one. */
export const AppOldestInput = z
  .string()
  .trim()
  .regex(/^(\d{1,4}(\.\d{1,4}){0,2}( \(\d{1,9}\))?)?$/)
  .transform((typed) => typed || null);
export interface AppOldest {
  oldest: string | null;
}
export interface PortalAppVersions extends AppOldest {
  /** Used in the last thirty days, by the last day each was, newest first. */
  versions: { version: string; lastDay: number; most: number }[];
}

/** Open sign-up (decision 1254): the settings, and what came of it. */
export interface PortalSignUp {
  settings: SignUpSettings;
  /** Accounts made this way, those on their way out included. */
  accounts: number;
  /** Messages sent in the last 24 hours. */
  sentToday: number;
}
/** The demo account with a password, for whoever reviews the iPhone app at Apple. */
export type PortalReview = { open: false } | { open: true; username: string; openedAt: number };
export interface ReviewOpened {
  username: string;
  password: string;
}

/** How members sign in beside a passkey, which is always on (decision 818). */
export interface PortalWays {
  /**
   * Signing in with Google: on, off, or "unset" while the Worker has no Google client, when it
   * cannot be turned on.
   */
  google: "on" | "off" | "unset";
}

/** What shared work holds, by kind. `here` is false when its Worker did not answer. */
export interface PortalSharedWork {
  here: boolean;
  figures: SharedFigures[];
}

/** How long a service has to fail without one good answer before the Overview names it. */
export const FAILING_NAMED_MS = 3600_000;

/** What the platform limits, where it is near (`CAPACITY_NEAR`, and `CAPACITY_DECIDE`). */
export type NearLimit = "database" | "vectors" | "members" | "stores";

/**
 * What is wrong now, for the top of the Overview (decision 1550): what the pages of the portal say
 * each for itself, as counts and the app's own names. A part is null when it could not be read.
 */
export interface PortalNow {
  /** What the keeper finds wrong, without the work that failed, which `letters` counts. */
  troubles: Trouble[] | null;
  /** When the keeper looked; null when it did not answer. */
  lookedAt: number | null;
  /** Services that are on and have failed at every call for `FAILING_NAMED_MS`. */
  failing: { id: Integration; since: number }[] | null;
  /** The month's spending against the ceiling for everyone. */
  spend: { spentEur: number; ceilingEur: number } | null;
  /** Messages the queue gave up on that are no longer tried again. */
  letters: number | null;
  /** Libraries whose move into a store failed. */
  failedMoves: number | null;
  /** Limits that are near. For `stores`: how many are near what one holds, of how many. */
  limits: { what: NearLimit; used: number; limit: number }[] | null;
}

/** The numbers on the portal's first page. */
export interface PortalOverview {
  /** Accounts that are not leaving: open and paused ones. */
  members: number;
  /** Those of them that came by open sign-up: they have a ceiling of their own. */
  signedUp: number;
  admins: number;
  /** Paused accounts, and accounts on their way out. */
  paused: number;
  leaving: number;
  /** Invites that can still be used. */
  openInvites: number;
  /** The ceiling on members: no invite is made once members and open invites reach it. */
  memberCeiling: number;
  /** Requests for an invitation that wait for an answer. Null, as the next two, when not read. */
  waitingRequests: number | null;
  /** Pages members shared with the admin that are still shared. */
  openReports: number | null;
  /** What members asked about their data and nobody answered yet, and how many are past their day. */
  dataRequests: { waiting: number; overdue: number } | null;
  /** Background jobs whose latest run failed. */
  failedJobs: number;
  /** Whether every library is being re-embedded. */
  reembedding: boolean;
  now: PortalNow;
  /** The latest records of the audit log. */
  latest: AuditEntry[];
}

export interface AdminApi {
  /**
   * Redeems a one-time sign-in ticket made for this state and starts a portal session. Null when
   * the ticket is not valid or its account is no longer an admin.
   */
  signIn(ticket: string, state: string): Promise<PortalSession | null>;
  /**
   * Who a session belongs to, with what waits for them; null when it is unknown, over, or no
   * longer an admin's.
   */
  session(token: string): Promise<PortalVisit | null>;
  signOut(token: string): Promise<void>;

  overview(token: string): Promise<Answer<PortalOverview>>;
  /** The accounts from the one at `from` on, a page of them at a time, as `find` asks for them. */
  members(token: string, from?: number, find?: MembersFind): Promise<Answer<PortalMembers>>;
  /** One account. */
  member(token: string, id: string): Promise<Answer<PortalMemberDetail | Failed>>;
  /**
   * Pauses, resumes, removes or restores a member's account. Removing pauses it at once and
   * deletes it after 30 days, until which restoring undoes it. Never an admin's account.
   */
  changeMember(
    token: string,
    change: MemberChange,
    id: string,
  ): Promise<Answer<{ state: MemberState; removalAt: number | null } | Failed>>;

  /** Sets how many invitations a member can still send, from 0 to 100. */
  setInvites(token: string, id: string, left: number): Promise<Answer<{ left: number } | Failed>>;
  /** The ceiling on members and the invitations a new member starts with. */
  limits(token: string): Promise<Answer<MemberLimits>>;
  /** Sets them. The input is a `MemberLimits`. */
  setLimits(token: string, input: unknown): Promise<Answer<MemberLimits | Failed>>;

  /** Fair use: the settings, what was spent this month, and each member's allowance and level. */
  /** `from` is the number of accounts to pass over: 0, or a page's `from` plus its length. */
  /** With `held`, only the accounts something waits for now. */
  fairUse(token: string, from?: number, held?: boolean): Promise<Answer<PortalFairUse>>;
  /** Sets the settings. The input is a `FairUse`. */
  setFairUse(token: string, input: unknown): Promise<Answer<FairUse | Failed>>;
  /** Sets what one member may use in a month, in euros, from 0 to 1,000. */
  setAllowance(
    token: string,
    id: string,
    eur: number,
  ): Promise<Answer<{ allowanceEur: number } | Failed>>;

  /** Statistics from the daily roll-up, for the last `days` days through today (at most 90). */
  statistics(token: string, days: number): Promise<Answer<PortalStatistics>>;
  /** The same figures for a file, which is written into the audit log. */
  downloadStatistics(token: string, days: number): Promise<Answer<PortalStatistics>>;

  /** The services of the integrations gateway: each one's switch, state and figures. */
  integrations(token: string): Promise<Answer<PortalIntegration[]>>;
  /**
   * Turns a service on or off. Off, the service is not called: what has another way goes that
   * way, and what has none waits until the service is on again.
   */
  setIntegration(
    token: string,
    id: string,
    on: boolean,
  ): Promise<Answer<PortalIntegration[] | Failed>>;

  /** What the keeper knows: what is wrong, errors nobody caught, backups and restore tests. */
  health(token: string): Promise<Answer<KeeperHealth | Failed>>;
  /** Messages the queue gave up on (decision 1082), counted by kind. What is in one is not told. */
  letters(token: string): Promise<Answer<DeadLetters[]>>;
  /** Sends those of a kind again, at most a hundred at once. */
  resendLetters(token: string, kind: string): Promise<Answer<{ count: number } | Failed>>;
  /** Deletes those of a kind that wait for the admin: their work is not done. */
  dropLetters(token: string, kind: string): Promise<Answer<{ count: number } | Failed>>;

  /** The feeds made from pages (issue #154), failing ones first. None says who asked for it. */
  /** Every feed made from a page; `away` when the Worker that keeps them does not answer. */
  feeds(token: string): Promise<Answer<ManagedFeed[] | Failed>>;
  feed(token: string, id: string): Promise<Answer<ManagedFeedDetail | Failed>>;
  /** What a recipe finds on the feed's page as it is now. Changes nothing. */
  previewFeed(token: string, id: string, recipe: unknown): Promise<Answer<FeedPreview | Failed>>;
  /** Changes a feed's name or recipe. The input is `{ title, recipe }`. */
  changeFeed(
    token: string,
    id: string,
    input: unknown,
  ): Promise<Answer<ManagedFeedDetail | Failed>>;
  /** Has a model write a new recipe for the page as it is now. It is shown, not saved. */
  repairFeed(
    token: string,
    id: string,
  ): Promise<Answer<{ recipe: FeedRecipe; preview: FeedPreview } | Failed>>;
  setFeedPaused(token: string, id: string, paused: boolean): Promise<Answer<ManagedFeed | Failed>>;
  /** Reads the feed's page now. */
  runFeed(token: string, id: string): Promise<Answer<ManagedFeed | Failed>>;
  removeFeed(token: string, id: string): Promise<Answer<{ ok: true } | Failed>>;

  /** How much work on public pages is kept for everybody (decision 999). No address, no member. */
  sharedWork(token: string): Promise<Answer<PortalSharedWork>>;
  /**
   * Removes all shared work made from an address, and keeps none from then on (`removed`), or
   * lets the address in again. Answers how many pieces went.
   */
  setSharedRemoved(
    token: string,
    address: string,
    removed: boolean,
  ): Promise<Answer<{ removed: number } | Failed>>;
  /**
   * Tells shared work again about every address the audit log says was removed, for when its
   * database was lost or made anew. Answers how many it was told. Safe to ask twice.
   */
  repeatSharedRemovals(token: string): Promise<Answer<{ told: number } | Failed>>;

  models(token: string): Promise<Answer<AiSettings>>;
  /** Sets a workload's model. The setting is an `AiSetting` of the workload's kind. */
  setModel(
    token: string,
    workload: string,
    setting: unknown,
  ): Promise<Answer<{ ok: true } | Failed>>;
  /** Returns a workload to the model the Worker's configuration names. */
  resetModel(token: string, workload: string): Promise<Answer<{ ok: true } | Failed>>;
  /** One real web search with the provider in use, to see that its key works. */
  tryWebSearch(token: string, query: string): Promise<Answer<WebSearchTrial | Failed>>;
  /** Starts re-embedding again with the model in use, for a run that stopped. */
  restartReembed(token: string): Promise<Answer<{ ok: true }>>;

  /** The invites somebody sent from the one at `from` on, newest first: every one, or one state's. */
  invites(token: string, from?: number, state?: InviteFilter): Promise<Answer<PortalInvites>>;
  /**
   * Makes an invite and e-mails it to its address. The input is a `CreateInvite`. The answer has
   * the link, this once, only when no e-mail carries it.
   */
  createInvite(token: string, input: unknown): Promise<Answer<CreatedInvite | Failed>>;
  /**
   * Invites several addresses with one note, each as `createInvite` does, and says what became of
   * each. An address that is there twice is invited once.
   */
  createInvites(
    token: string,
    input: { addresses: string[]; note?: string },
  ): Promise<Answer<{ invited: InvitedAddress[] } | Failed>>;
  /**
   * Sends an open invite again: a new link for the same invite, open for fourteen days from now.
   * The old link ends once the message was taken; until then, and when it is not, nothing changes.
   */
  resendInvite(token: string, id: string): Promise<Answer<Invite | Failed>>;
  /** Withdraws an invite that has not been used. */
  revokeInvite(token: string, id: string): Promise<Answer<Invite | Failed>>;

  /** The requests for an invitation that wait, and whether the form takes more. */
  requests(token: string): Promise<Answer<InviteRequests>>;
  /**
   * Answers a request with an invite, e-mailed to its address, and removes the request. As with
   * `createInvite`, the answer has the link only when no e-mail carries it.
   */
  approveRequest(token: string, id: string): Promise<Answer<CreatedInvite | Failed>>;
  /**
   * Answers several with an invite each, in the order given, until the ceiling is reached. Those
   * it did not reach still wait.
   */
  approveRequests(token: string, ids: string[]): Promise<Answer<RequestsApproved>>;
  /** Removes several. Nothing is sent to their addresses. */
  declineRequests(token: string, ids: string[]): Promise<Answer<{ declined: number }>>;
  /** Removes a request. Nothing is sent to its address. */
  declineRequest(token: string, id: string): Promise<Answer<{ ok: true } | Failed>>;
  /** Opens the form on the landing page, or closes it. */
  setRequestsOpen(token: string, open: boolean): Promise<Answer<{ open: boolean }>>;

  /** How members sign in beside a passkey. */
  ways(token: string): Promise<Answer<PortalWays>>;
  /**
   * Turns signing in with Google on or off. Off stops new sign-ins with Google, new accounts
   * made with it, and adding it; sessions that are open stay open.
   */
  setGoogle(token: string, on: boolean): Promise<Answer<PortalWays | Failed>>;

  /** Whether anybody can make an account, and the limits that hold (decision 1254). */
  signUp(token: string): Promise<Answer<PortalSignUp>>;
  /** Sets them. The input is a `SignUpSettings`. */
  setSignUp(token: string, input: unknown): Promise<Answer<SignUpSettings | Failed>>;
  /** The versions of the iPhone app in use, and the oldest one served. */
  appVersions(token: string): Promise<Answer<PortalAppVersions>>;
  /** Sets the oldest one served, from what was typed (`AppOldestInput`). */
  setOldestApp(token: string, input: unknown): Promise<Answer<AppOldest | Failed>>;
  /** Whether the App Store's reviewer has a way in (decision 1252). */
  review(token: string): Promise<Answer<PortalReview>>;
  /** Opens it, or gives it a new password while it is open. The answer has the password, once. */
  openReview(token: string): Promise<Answer<ReviewOpened | Failed>>;
  /** Closes it and removes its demo account. */
  closeReview(token: string): Promise<Answer<{ ok: true } | Failed>>;

  /** Every background job with its latest runs. Error texts carry no address or site name. */
  jobs(token: string): Promise<Answer<JobState[]>>;
  /** One job's runs of the last fourteen days, newest first, 100 a page; or its failures alone. */
  jobRuns(
    token: string,
    job: string,
    options?: { failed?: boolean; before?: string },
  ): Promise<Answer<JobRuns | Failed>>;
  runJob(token: string, job: string): Promise<Answer<{ run: JobRun } | { busy: JobRun } | Failed>>;

  /** Where the libraries live and how the moves into stores go: counts, and nothing of a library. */
  stores(token: string): Promise<Answer<PortalStores>>;
  /**
   * Asks for libraries to be moved into stores of their own (decision 1164): the admin's own
   * (`mine`), and once that lives in its store the next group of the others (`next`).
   */
  askMoves(token: string, who: MovesAsked): Promise<Answer<{ asked: number } | Failed>>;

  /** The pages members shared with the admin and still share, newest first. */
  reports(token: string): Promise<Answer<PortalReport[]>>;
  /** One shared page with what went wrong on it. Recorded in the audit log, by the report's id. */
  report(token: string, id: string): Promise<Answer<PortalReportDetail | Failed>>;
  /** One shared page's saved copy. Recorded in the audit log, by the report's id. */
  reportCopy(token: string, id: string): Promise<Answer<ReportCopy | Failed>>;
  /**
   * Ends a share with an answer its member reads where they reported the page (`ReportDone`).
   * Recorded in the audit log by the report's id, without the answer's words.
   */
  answerReport(token: string, id: string, input: unknown): Promise<Answer<{ ok: true } | Failed>>;

  /** The messages to every member that are still kept. */
  announcements(token: string): Promise<Answer<PortalAnnouncements>>;
  /** Sends one (`AnnouncementInput`). The audit log has how many accounts there were, and no word. */
  announce(token: string, input: unknown): Promise<Answer<{ id: string } | Failed>>;
  /** Takes one back: nobody is shown it from then on. */
  withdrawAnnouncement(token: string, id: string): Promise<Answer<{ ok: true } | Failed>>;

  /** What members asked about their data: those that wait, the first due first, then the answered. */
  dataRequests(token: string): Promise<Answer<PortalDataRequest[]>>;
  /** Answers one, once. The answer is shown to its member and is not in the audit log. */
  answerDataRequest(
    token: string,
    id: string,
    answer: string,
  ): Promise<Answer<{ ok: true } | Failed>>;

  /** The audit log, newest first, 50 records a page, or the part of it that `find` asks for. */
  audit(token: string, before?: string, find?: AuditFind): Promise<Answer<AuditPage>>;
  /**
   * Writes into the audit log that a library's data was read outside the portal: which store, and
   * for which of the two reasons. Nothing else is taken: no name, and no words of the admin's.
   */
  recordOutsideRead(
    token: string,
    reason: OutsideReason,
    store: OutsideStore,
  ): Promise<Answer<{ ok: true } | Failed>>;
}

/** Whose libraries a press asks to be moved: the admin's own, or the next group of the others. */
export const MOVES_ASKED = ["mine", "next"] as const;
export type MovesAsked = (typeof MOVES_ASKED)[number];
/** A move takes minutes: one that is open for longer than this has something wrong with it. */
export const MOVE_STUCK_MS = 3600_000;
/** How many libraries one press asks for. */
export const MOVES_AT_ONCE = 10;
/**
 * Why a move ended without moving its library, in the app's own words. `holds`: the library's
 * store says it lives there already, so the register is what is wrong (decision 1500).
 */
export const MOVE_FAILURES = ["differs", "tries", "account", "holds"] as const;
export type MoveFailure = (typeof MOVE_FAILURES)[number];

/** Where the libraries live (decision 998) and how their moves go. Counts only. */
export interface PortalStores {
  /**
   * Accounts that are not on their way out, by where their library lives. One is `moving` from
   * the moment its move is asked for until its library lives in its store.
   */
  places: { shared: number; moving: number; own: number };
  /** Moves that were asked for and have not ended. */
  open: number;
  /** Of those, the ones asked for longer ago than `MOVE_STUCK_MS`. */
  stuck: number;
  /** Libraries that do not say they live in a store and whose last move failed, by why. */
  failed: { reason: MoveFailure; libraries: number }[];
  /** Where the admin's own library lives, said as in `places`. */
  mine: "shared" | "moving" | "own";
}

/** Every method of `AdminApi`, for tests that must try each one. */
export const ADMIN_API_METHODS = [
  "signIn",
  "session",
  "signOut",
  "overview",
  "members",
  "member",
  "changeMember",
  "setInvites",
  "limits",
  "setLimits",
  "fairUse",
  "setFairUse",
  "setAllowance",
  "statistics",
  "downloadStatistics",
  "health",
  "letters",
  "resendLetters",
  "dropLetters",
  "integrations",
  "setIntegration",
  "feeds",
  "feed",
  "previewFeed",
  "changeFeed",
  "repairFeed",
  "setFeedPaused",
  "runFeed",
  "removeFeed",
  "sharedWork",
  "setSharedRemoved",
  "repeatSharedRemovals",
  "models",
  "setModel",
  "resetModel",
  "tryWebSearch",
  "restartReembed",
  "invites",
  "createInvite",
  "createInvites",
  "resendInvite",
  "revokeInvite",
  "requests",
  "approveRequest",
  "approveRequests",
  "declineRequests",
  "declineRequest",
  "setRequestsOpen",
  "ways",
  "setGoogle",
  "signUp",
  "setSignUp",
  "appVersions",
  "setOldestApp",
  "review",
  "openReview",
  "closeReview",
  "jobs",
  "jobRuns",
  "runJob",
  "stores",
  "askMoves",
  "reports",
  "report",
  "reportCopy",
  "answerReport",
  "announcements",
  "announce",
  "withdrawAnnouncement",
  "dataRequests",
  "answerDataRequest",
  "audit",
  "recordOutsideRead",
] as const satisfies readonly (keyof AdminApi)[];
