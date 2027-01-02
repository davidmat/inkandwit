/**
 * A stand-in for the API Worker's `AdminService` (`AdminApi`): accounts, settings and sessions in
 * memory, and a list of every call made, so a test can say what the portal asked for and what it
 * never did. The real service is tested in apps/api/test/admin-service.test.ts.
 */
import type {
  AdminApi,
  AiSetting,
  AiSettings,
  Answer,
  AuditEntry,
  AuditFind,
  DeadLetters,
  Failed,
  FairUseLevel,
  FairUseMember,
  FeedPreview,
  FeedRecipe,
  Invite,
  InvitedAddress,
  InviteFilter,
  InviteRequest,
  JobRun,
  JobState,
  KeeperHealth,
  ManagedFeedDetail,
  MemberChange,
  MemberFilter,
  MemberLimits,
  MemberSort,
  MemberState,
  MembersFind,
  MovesAsked,
  OutsideReason,
  OutsideStore,
  PortalAdmin,
  PortalAnnouncements,
  PortalAppVersions,
  PortalDataRequest,
  PortalFairUse,
  PortalIntegration,
  PortalMember,
  PortalMemberDetail,
  PortalMembers,
  PortalNow,
  PortalReportDetail,
  PortalReview,
  PortalSharedWork,
  PortalSignUp,
  PortalStatistics,
  PortalStores,
  PortalWays,
  RefusalKind,
  RunMark,
} from "@library/schema";
import {
  AnnouncementInput,
  AppOldestInput,
  FairUse,
  INVITES_AT_ONCE,
  INVITES_PAGE,
  MOVES_AT_ONCE,
  OUTSIDE_REASONS,
  OUTSIDE_STORES,
  RECENT_RUNS,
  REMOVAL_GRACE_DAYS,
  ReportDone,
  SignUpSettings,
} from "@library/schema";
import { demoStatistics } from "./statistics-demo";

const REFUSED = { refused: true } as const;
/** A refusal, as the service answers it. */
const no = (kind: RefusalKind, error: string): Failed => ({ error, kind });
const NO_FEED = no("missing", "There is no such feed, or no longer.");
const FEEDS_AWAY = no("away", "The feeds' own Worker does not answer.");
export const T0 = Date.UTC(2026, 11, 19, 9, 30);

/** A measured score, as the bench's report prints it. */
const score = (value: number, more: { older?: boolean; effort?: "low" } = {}) => ({
  score: value,
  cases: 24,
  failed: 0,
  run: "0a1b2c3d",
  date: "2026-12-09",
  version: "set+prompt",
  ...more,
});

/**
 * The feed checks' runs, newest first: some that failed, one an admin asked for, one that was cut
 * off, and some that took long.
 */
const FEED_RUNS: JobRun[] = Array.from({ length: 32 }, (_, i) => {
  const began = T0 - i * 15 * 60_000;
  const failed = i === 0 || i === 6 || i === 24;
  const ms = [2000, 41_000, 38_000, 900][i] ?? 1200 + ((i * 700) % 5000);
  return {
    id: `run-${i === 0 ? 1 : `feeds-${i}`}`,
    job: "periodicals",
    trigger: i === 3 ? "admin" : "cron",
    by: i === 3 ? "Owner" : null,
    status: failed ? "failed" : "ok",
    result: failed ? (i === 24 ? { queued: 4 } : null) : { queued: i % 4, expired: 0 },
    error: failed ? (i === 6 ? "it did not finish" : "could not read [address]") : null,
    queuedAt: began,
    startedAt: began,
    finishedAt: i === 6 ? null : began + ms,
  };
});
const marksOf = (runs: JobRun[]): RunMark[] =>
  runs.slice(0, RECENT_RUNS).map((run) => ({
    at: run.queuedAt,
    status: run.status === "failed" ? "failed" : "ok",
    ms: run.startedAt !== null && run.finishedAt !== null ? run.finishedAt - run.startedAt : null,
  }));

const chat = (model: string, input: number, output: number): AiSetting => ({
  kind: "chat",
  model,
  price: { input, output },
});

export class Library implements AdminApi {
  /** Accounts that are admins now. */
  admins = new Map<string, string>([["owner", "Owner"]]);
  tickets = new Map<string, { state: string; adminId: string }>();
  sessions = new Map<string, string>();
  /** Every call but `session`, as `[method, ...arguments after the token]`. */
  calls: unknown[][] = [];
  failing: string | null = null;
  #next = 1;

  membersList: PortalMember[] = [
    {
      id: "owner",
      name: "Owner",
      admin: true,
      state: "open",
      closedBy: null,
      removalAt: null,
      joinedAt: T0,
      passkeys: 2,
      google: false,
      lastSignInAt: T0,
      email: "owner@example.test",
      emailVerified: true,
      invitesLeft: 3,
    },
    {
      id: "m2",
      name: '<script>alert("x")</script>',
      admin: false,
      state: "open",
      closedBy: null,
      removalAt: null,
      joinedAt: T0 + 3600_000,
      passkeys: 1,
      google: true,
      lastSignInAt: null,
      email: "m2@example.test",
      emailVerified: false,
      invitesLeft: 0,
    },
  ];
  memberLimits: MemberLimits = { memberCeiling: 25, newMemberInvites: 3 };
  fairUseSettings: FairUse = {
    newMemberAllowanceEur: 10,
    ceilingEur: 150,
    dailySaves: 300,
    dailyXPosts: 200,
    storageGb: 10,
  };
  /** How many accounts one answer of fair use lists: 500 when deployed. */
  fairUsePage = 500;
  /** How many accounts one answer of the members page lists. */
  membersPage = 500;
  /** What each account keeps in files, in bytes, and when that was measured: by member id. */
  stored: Record<string, { storedBytes: number; measuredAt: number }> = {
    owner: { storedBytes: 3_420_000_000, measuredAt: Date.UTC(2026, 11, 20, 3) },
  };
  /** What each member spent this month, and may: by member id. */
  spend: Record<string, { allowanceEur: number; spentEur: number; level: FairUseLevel }> = {
    owner: { allowanceEur: 50, spentEur: 12.4, level: "normal" },
    m2: { allowanceEur: 10, spentEur: 10.25, level: "essential-only" },
  };
  /** The roll-up's figures, or null before the first count. Tests may put their own here. */
  figures: ((days: number) => PortalStatistics) | null = (days) => demoStatistics(days, T0);
  /** Whether the mail service takes an invite's message. */
  mail = true;
  inviteList: Invite[] = [
    {
      id: "inv-open",
      note: "for Grace",
      email: "grace@example.test",
      sent: true,
      invitedBy: "Owner",
      invitedById: "owner",
      createdAt: T0,
      expiresAt: Date.now() + 5 * 86_400_000,
      usedAt: null,
      usedBy: null,
      usedById: null,
      revoked: false,
    },
    {
      id: "inv-used",
      note: null,
      email: null,
      sent: false,
      invitedBy: null,
      invitedById: null,
      createdAt: T0,
      expiresAt: T0 + 86_400_000,
      usedAt: T0 + 1000,
      usedBy: "Ada",
      usedById: "ada",
      revoked: false,
    },
  ];
  /** Whether the landing page's form takes requests. */
  requestsOpen = true;
  /** Signing in with Google, as the admin set it. */
  google: PortalWays["google"] = "off";
  /** The integrations gateway's services: one answering, one failing, one never called, one off. */
  services: PortalIntegration[] = [
    {
      id: "x",
      on: true,
      ready: true,
      lastOkAt: T0 - 9 * 60_000,
      lastFailedAt: T0 - 3 * 86_400_000,
      lastFailure: "limited",
      failingSince: null,
      today: { calls: 14, failed: 0, ms: 14 * 430 },
      week: { calls: 96, failed: 1, ms: 96 * 415 },
      quota: { used: 31, limit: 2000 },
    },
    {
      id: "websearch",
      on: true,
      ready: true,
      lastOkAt: T0 - 26 * 3600_000,
      lastFailedAt: T0 - 40 * 60_000,
      lastFailure: "refused",
      failingSince: T0 - 5 * 3600_000,
      today: { calls: 3, failed: 3, ms: 3 * 610 },
      week: { calls: 21, failed: 3, ms: 21 * 1_290 },
      quota: null,
    },
    {
      id: "rendering",
      on: true,
      ready: true,
      lastOkAt: null,
      lastFailedAt: null,
      lastFailure: null,
      failingSince: null,
      today: { calls: 0, failed: 0, ms: 0 },
      week: { calls: 0, failed: 0, ms: 0 },
      quota: null,
    },
    {
      id: "transcripts",
      on: false,
      ready: true,
      lastOkAt: T0 - 2 * 86_400_000,
      lastFailedAt: null,
      lastFailure: null,
      failingSince: null,
      today: { calls: 0, failed: 0, ms: 0 },
      week: { calls: 5, failed: 0, ms: 5 * 51_800 },
      quota: null,
    },
  ];
  /** What members asked about their data: one past its day, one that waits, one answered. */
  dataRequestList: PortalDataRequest[] = [
    {
      id: "data-1",
      kind: "erasure",
      // A member typed this: the page shows it as text.
      words: "Please delete <b>what the logs hold</b> about me.",
      createdAt: T0 - 40 * 86_400_000,
      dueAt: T0 - 10 * 86_400_000,
      answer: null,
      answeredAt: null,
      member: { id: "m2", name: "Grace" },
      overdue: true,
    },
    {
      id: "data-2",
      kind: "access",
      words: "",
      createdAt: Date.now(),
      dueAt: Date.now() + 31 * 86_400_000,
      answer: null,
      answeredAt: null,
      member: { id: "m2", name: "Grace" },
      overdue: false,
    },
    {
      id: "data-3",
      kind: "correction",
      words: "My name has one l.",
      createdAt: T0 - 60 * 86_400_000,
      dueAt: T0 - 30 * 86_400_000,
      answer: "It has one now.",
      answeredAt: T0 - 50 * 86_400_000,
      member: { id: "m2", name: "Grace" },
      overdue: false,
    },
  ];
  requestList: InviteRequest[] = [
    {
      id: "req-1",
      email: "ada@example.test",
      // A stranger typed this: the page shows it as text.
      words: '<img src=x onerror="alert(1)"> A friend of Grace.',
      createdAt: T0,
      expiresAt: T0 + 90 * 86_400_000,
      known: null,
    },
    {
      id: "req-2",
      email: "m2@example.test",
      words: null,
      createdAt: T0 + 3600_000,
      expiresAt: T0 + 3600_000 + 90 * 86_400_000,
      known: "member",
    },
  ];
  settings: AiSettings = {
    workloads: [
      {
        workload: "summarise",
        kind: "chat",
        current: chat("anthropic/sonnet", 3, 15),
        default: chat("anthropic/sonnet", 3, 15),
        changed: null,
      },
      {
        workload: "agent",
        kind: "chat",
        current: chat("custom/unlisted", 1, 1),
        default: chat("anthropic/sonnet", 3, 15),
        changed: { at: T0, by: "owner" },
      },
      {
        workload: "embed",
        kind: "embedding",
        current: {
          kind: "embedding",
          model: "@cf/embed",
          protocol: "workers-ai",
          dimensions: 1024,
          minSimilarity: 0.4,
          price: { input: 0.01, output: 0 },
        },
        default: {
          kind: "embedding",
          model: "@cf/embed",
          protocol: "workers-ai",
          dimensions: 1024,
          minSimilarity: 0.4,
          price: { input: 0.01, output: 0 },
        },
        changed: null,
      },
      {
        workload: "websearch",
        kind: "search",
        current: { kind: "search", model: "exa", limit: 5, price: { input: 5000, output: 0 } },
        default: { kind: "search", model: "exa", limit: 5, price: { input: 5000, output: 0 } },
        changed: null,
      },
    ],
    catalogue: [
      {
        model: "anthropic/sonnet",
        label: "Sonnet",
        provider: "Anthropic",
        kind: "chat",
        price: { input: 3, output: 15 },
        scores: { summarise: score(0.91, { older: true }) },
      },
      {
        model: "anthropic/haiku",
        label: "Haiku",
        provider: "Anthropic",
        kind: "chat",
        price: { input: 1, output: 5 },
        scores: { summarise: score(0.95, { effort: "low" }) },
      },
      {
        model: "mistral/small",
        label: "Mistral Small",
        provider: "Mistral",
        kind: "chat",
        price: { input: 0.1, output: 0.3 },
      },
      {
        model: "@cf/embed",
        label: "Embedder",
        provider: "Workers AI",
        kind: "embedding",
        price: { input: 0.01, output: 0 },
        dimensions: 1024,
      },
      {
        model: "exa",
        label: "Exa",
        provider: "Exa",
        kind: "search",
        price: { input: 5000, output: 0 },
        limit: 5,
      },
    ],
    embedDimensions: 1024,
    reembed: null,
  };
  /** Where the libraries live: one move failed before. */
  storeState: PortalStores = {
    places: { shared: 14, moving: 0, own: 0 },
    open: 0,
    stuck: 0,
    failed: [{ reason: "tries", libraries: 1 }],
    mine: "shared",
  };
  jobList: JobState[] = [
    {
      job: "periodicals",
      recent: marksOf(FEED_RUNS),
      last: {
        id: "run-1",
        job: "periodicals",
        trigger: "cron",
        by: null,
        status: "failed",
        result: null,
        error: "could not read [address]",
        queuedAt: T0,
        startedAt: T0,
        finishedAt: T0 + 2000,
      },
      active: null,
    },
    {
      job: "bulletin",
      recent: [{ at: T0, status: "ok", ms: 500 }],
      last: {
        id: "run-2",
        job: "bulletin",
        trigger: "admin",
        by: "Owner",
        status: "ok",
        result: { faded: 2, reported: 1, pruned: 0 },
        error: null,
        queuedAt: T0,
        startedAt: T0,
        finishedAt: T0 + 500,
      },
      active: null,
    },
  ];
  /** Work the queue gave up on. */
  letterList: DeadLetters[] = [
    { kind: "enrich", count: 12, stuck: 0, oldest: 1_766_390_000_000, newest: 1_766_395_000_000 },
    { kind: "check", count: 3, stuck: 3, oldest: 1_766_200_000_000, newest: 1_766_210_000_000 },
  ];
  /** What is wrong now, at the top of the Overview: one of each thing it can say. */
  now: PortalNow = {
    troubles: [{ what: "step", step: "retention" }, { what: "backup" }],
    lookedAt: Date.now() - 2 * 60_000,
    failing: [{ id: "websearch", since: Date.now() - 5 * 3600_000 }],
    spend: { spentEur: 220.85, ceilingEur: 150 },
    letters: 3,
    failedMoves: 1,
    limits: [{ what: "database", used: 5_600_000_000, limit: 10_000_000_000 }],
  };
  /** What the keeper knows: a day with something of everything on it. */
  keeper: KeeperHealth | Failed = {
    troubles: [{ what: "step", step: "retention" }, { what: "backup" }],
    faults: [
      {
        worker: "api",
        place: "GET /items/:value",
        kind: "TypeError",
        frame: "Library.getItem (index.js:120)",
        count: 1204,
        today: 7,
        firstAt: 1_766_300_000_000,
        lastAt: 1_766_400_000_000,
      },
    ],
    backups: [
      {
        id: "2025-12-22-b",
        startedAt: 1_766_368_800_000,
        finishedAt: 1_766_368_900_000,
        rows: 0,
        bytes: 0,
        files: 0,
        filesBytes: 0,
        filesGone: 0,
        filesLost: 0,
        error: "D1_ERROR: no such table: <b>items</b>",
      },
      {
        id: "2025-12-21-a",
        startedAt: 1_766_282_400_000,
        finishedAt: 1_766_282_500_000,
        rows: 48_213,
        bytes: 9_400_000,
        files: 31,
        filesBytes: 52_000_000,
        filesGone: 3,
        filesLost: 2,
        error: null,
      },
    ],
    restores: [
      {
        id: "test-1",
        kind: "test",
        backup: "2025-12-21-a",
        startedAt: 1_766_289_600_000,
        finishedAt: 1_766_289_700_000,
        rows: 48_213,
        skipped: 0,
        files: 200,
        error: null,
      },
    ],
  };
  /**
   * Feeds made from pages. One works; one fails, its page names a feed of its own now, and its
   * name and entries try the portal's escaping.
   */
  feedList: ManagedFeedDetail[] = [
    {
      id: "feed-1",
      address: "https://feeds.example/0a1b.atom",
      title: "Engineering notes",
      pageUrl: "https://notes.example/blog",
      state: "active",
      createdAt: T0,
      lastRunAt: T0 + 3600_000,
      nextRunAt: T0 + 4 * 3600_000,
      lastFound: 12,
      failingSince: null,
      problem: null,
      ownFeed: null,
      lastReadAt: T0 + 2 * 3600_000,
      recipe: { entry: "article.post", link: "h2 a", title: null, date: "time", summary: null },
      entries: [
        {
          url: "https://notes.example/blog/queues",
          title: "How we moved a queue",
          published: T0 - 86_400_000,
          summary: "In four steps.",
        },
      ],
    },
    {
      id: "feed-2",
      address: "https://feeds.example/2c3d.atom",
      title: '<script>alert("feed")</script>',
      pageUrl: "https://moved.example/news?tag=<b>",
      state: "active",
      createdAt: T0,
      lastRunAt: T0 + 3600_000,
      nextRunAt: T0 + 7 * 3600_000,
      lastFound: 0,
      failingSince: T0,
      problem: "empty",
      ownFeed: "https://moved.example/feed.xml",
      lastReadAt: null,
      recipe: { entry: 'li[class="a"]', link: null, title: "h3", date: null, summary: "p" },
      entries: [
        {
          url: "https://moved.example/1",
          title: "<img src=x>",
          published: T0,
          summary: null,
        },
      ],
    },
  ];
  /** What a recipe finds, as the service answers it. */
  preview: FeedPreview = {
    entries: [
      {
        url: "https://notes.example/blog/found",
        title: "Found <b>now</b>",
        published: null,
        summary: null,
      },
    ],
  };
  log: Omit<AuditEntry, "about">[] = [
    {
      id: "a1",
      at: T0,
      adminId: "owner",
      adminName: "Owner",
      via: "portal",
      action: "model.set",
      subject: "summarise",
      before: { model: "anthropic/sonnet" },
      after: { model: "anthropic/haiku" },
    },
  ];

  /**
   * The pages members share with the admin. One could not be read and was shared with words that
   * try the portal's escaping; one was read, and its copy is a page with a script in it.
   */
  reportList: PortalReportDetail[] = [
    {
      id: "rep-1",
      member: { id: "m2", name: '<script>alert("x")</script>' },
      createdAt: T0 + 2 * 3600_000,
      until: T0 + 2 * 3600_000 + 30 * 86_400_000,
      openedAt: null,
      note: 'It never opens. <img src=x> "Why?"\nA second line.',
      url: "https://paywalled.example/2026/the-end-of-search?ref=<b>",
      title: null,
      type: "article",
      status: "failed",
      itemError: "The page answered 403 and the extension sent no copy.",
      stages: [
        {
          stage: "snapshot",
          status: "failed",
          attempts: 3,
          error: "fetch https://paywalled.example/2026/the-end-of-search failed: 403",
        },
      ],
      copy: null,
      extraction: null,
      text: null,
      textCut: false,
    },
    {
      id: "rep-2",
      member: { id: "owner", name: "Owner" },
      createdAt: T0 + 3600_000,
      until: T0 + 3600_000 + 30 * 86_400_000,
      openedAt: T0 + 5 * 3600_000,
      note: "",
      url: "https://example.com/on-saving-things",
      title: "On saving things",
      type: "article",
      status: "ready",
      itemError: null,
      stages: [
        { stage: "snapshot", status: "done", attempts: 1, error: null },
        { stage: "extract", status: "done", attempts: 1, error: null },
        { stage: "enrich", status: "queued", attempts: 0, error: null },
      ],
      copy: { method: "client", contentType: "text/html", size: 48_210, savedAt: T0 + 3600_000 },
      extraction: { extractor: "defuddle", version: "0.6.4", quality: 0.82 },
      text: "On saving things\n\nParagraph 1 of an article. <script>alert(2)</script>\n  Indented line.",
      textCut: true,
    },
  ];
  /** What `reportCopy` hands out for a page that has a copy. */
  copyBytes = new TextEncoder().encode(
    "<!doctype html><title>On saving things</title><script>alert(3)</script>",
  );

  /** A ticket the API would have made for this state. */
  ticket(state: string, adminId = "owner"): string {
    const ticket = `ticket-${this.#next++}`;
    this.tickets.set(ticket, { state, adminId });
    return ticket;
  }

  #admin(token: string): PortalAdmin | null {
    const id = this.sessions.get(token);
    const name = id === undefined ? undefined : this.admins.get(id);
    return id !== undefined && name !== undefined ? { id, name } : null;
  }

  #call<T>(token: string, name: string, args: unknown[], answer: () => T): Answer<T> {
    if (!this.#admin(token)) return REFUSED;
    this.calls.push([name, ...args]);
    if (this.failing === name) throw new Error("the service broke");
    return answer();
  }

  async signIn(ticket: string, state: string) {
    const made = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    const name = made ? this.admins.get(made.adminId) : undefined;
    if (!made || made.state !== state || name === undefined) return null;
    const token = `portal-session-${this.#next++}-${"x".repeat(24)}`;
    this.sessions.set(token, made.adminId);
    return { token, admin: { id: made.adminId, name }, expiresAt: Date.now() + 12 * 3600_000 };
  }
  async session(token: string) {
    const admin = this.#admin(token);
    if (!admin) return null;
    const waiting = {
      requests: this.requestList.length,
      reports: this.reportList.length,
      dataRequests: this.dataRequestList.filter((r) => r.answeredAt === null).length,
      health: this.now.troubles && this.now.troubles.length + (this.now.letters ? 1 : 0),
    };
    return { ...admin, waiting };
  }
  async signOut(token: string) {
    if (this.#admin(token)) this.calls.push(["signOut"]);
    this.sessions.delete(token);
  }

  async overview(token: string) {
    return this.#call(token, "overview", [], () => ({
      members: this.membersList.filter((m) => m.state !== "leaving").length,
      signedUp: 0,
      admins: 1,
      paused: this.membersList.filter((m) => m.state === "paused").length,
      leaving: this.membersList.filter((m) => m.state === "leaving").length,
      openInvites: 1,
      memberCeiling: this.memberLimits.memberCeiling,
      failedJobs: 1,
      reembedding: false,
      waitingRequests: this.requestList.length,
      openReports: this.reportList.length,
      dataRequests: {
        waiting: this.dataRequestList.filter((r) => r.answeredAt === null).length,
        overdue: this.dataRequestList.filter((r) => r.overdue).length,
      },
      now: this.now,
      latest: this.#log(),
    }));
  }
  /** As the service does: by the beginning of a name or an address, one state, one order. */
  async members(token: string, from = 0, find: MembersFind = {}) {
    return this.#call(token, "members", [from, find], (): PortalMembers => {
      const text = (find.text ?? "").toLowerCase();
      const is: Record<MemberFilter, (m: PortalMember) => boolean> = {
        everyone: () => true,
        open: (m) => m.state === "open",
        paused: (m) => m.state === "paused",
        leaving: (m) => m.state === "leaving",
        unconfirmed: (m) => !m.emailVerified,
        "no-session": (m) => m.lastSignInAt === null,
      };
      const order: Record<MemberSort, (a: PortalMember, b: PortalMember) => number> = {
        joined: (a, b) => a.joinedAt - b.joinedAt,
        name: (a, b) => a.name.localeCompare(b.name),
        "signed-in": (a, b) => (b.lastSignInAt ?? 0) - (a.lastSignInAt ?? 0),
      };
      const found = this.membersList
        .filter((m) => [m.name, m.email ?? ""].some((t) => t.toLowerCase().startsWith(text)))
        .filter(is[find.state ?? "everyone"])
        .sort(order[find.sort ?? "joined"]);
      return {
        total: found.length,
        everyone: this.membersList.length,
        from,
        members: found.slice(from, from + this.membersPage),
      };
    });
  }
  async member(token: string, id: string) {
    return this.#call(token, "member", [id], (): PortalMemberDetail | Failed => {
      const member = this.membersList.find((m) => m.id === id);
      if (!member) return no("missing", "There is no such account.");
      return {
        member,
        came:
          id === "owner"
            ? { by: "invite", from: null }
            : { by: "invite", from: { id: "owner", name: "Owner" } },
        monthStart: Date.UTC(2026, 11, 1),
        fairUse: this.#use(member),
        invitesHeld: 1,
        library: { place: "shared", moveAskedAt: null },
        reports: this.reportList
          .filter((r) => r.member.id === id)
          .map(({ id, createdAt, openedAt }) => ({ id, createdAt, openedAt })),
        dataRequests: this.dataRequestList
          .filter((r) => r.member.id === id && r.answeredAt === null)
          .map(({ id, kind, createdAt, dueAt, overdue }) => ({
            id,
            kind,
            createdAt,
            dueAt,
            overdue,
          })),
        audit: this.#log().filter((entry) => entry.subject === id),
      };
    });
  }
  /** As the service does: each change only from the state it applies to, never to an admin. */
  async changeMember(token: string, change: MemberChange, id: string) {
    return this.#call(token, "changeMember", [change, id], () => {
      const member = this.membersList.find((m) => m.id === id);
      if (!member) return no("missing", "no such member");
      if (member.admin && (change === "pause" || change === "remove"))
        return no("taken", "An admin's account cannot be paused or removed.");
      const from: Record<MemberChange, MemberState[]> = {
        pause: ["open"],
        resume: ["paused"],
        remove: ["open", "paused"],
        restore: ["leaving"],
      };
      if (!from[change].includes(member.state))
        return no("taken", `This account cannot be changed that way now (${change}).`);
      const removalAt = change === "remove" ? Date.now() + REMOVAL_GRACE_DAYS * 86_400_000 : null;
      member.state = change === "pause" ? "paused" : change === "remove" ? "leaving" : "open";
      member.closedBy = member.state === "open" ? null : "admin";
      member.removalAt = removalAt;
      return { state: member.state, removalAt };
    });
  }
  async setInvites(token: string, id: string, left: number) {
    return this.#call(token, "setInvites", [id, left], () => {
      const member = this.membersList.find((m) => m.id === id);
      if (!member) return no("missing", "no such member");
      if (!Number.isInteger(left) || left < 0 || left > 100)
        return no("refused", "A member can have from 0 to 100 invitations left.");
      member.invitesLeft = left;
      return { left };
    });
  }
  async limits(token: string) {
    return this.#call(token, "limits", [], () => this.memberLimits);
  }
  async setLimits(token: string, input: unknown) {
    return this.#call(token, "setLimits", [input], () => {
      const { memberCeiling, newMemberInvites } = input as MemberLimits;
      if (!Number.isInteger(memberCeiling) || memberCeiling < 1 || memberCeiling > 10_000)
        return no("refused", "The ceiling is a whole number from 1 to 10,000.");
      if (!Number.isInteger(newMemberInvites) || newMemberInvites < 0 || newMemberInvites > 100)
        return no("refused", "A new member starts with 0 to 100 invitations.");
      this.memberLimits = { memberCeiling, newMemberInvites };
      return this.memberLimits;
    });
  }
  #use(m: PortalMember): FairUseMember {
    return {
      id: m.id,
      name: m.name,
      ...(this.spend[m.id] ?? { allowanceEur: 10, spentEur: 0, level: "normal" as const }),
      // An account whose files were never measured has no figure.
      storedBytes: this.stored[m.id]?.storedBytes ?? null,
      measuredAt: this.stored[m.id]?.measuredAt ?? null,
      full: (this.stored[m.id]?.storedBytes ?? 0) >= this.fairUseSettings.storageGb * 1e9,
    };
  }
  /** As the service does: those held back first, then by the share of the allowance used. */
  async fairUse(token: string, from = 0, held = false) {
    return this.#call(token, "fairUse", [from, held], (): PortalFairUse => {
      const everyone = this.membersList
        .filter((m) => m.state !== "leaving")
        .map((m) => this.#use(m));
      const waits = (m: FairUseMember) => m.level !== "normal" || m.full;
      const members = everyone
        .filter((m) => !held || waits(m))
        .sort(
          (a, b) =>
            Number(waits(b)) - Number(waits(a)) ||
            b.spentEur / b.allowanceEur - a.spentEur / a.allowanceEur,
        );
      const spentEur = everyone.reduce((sum, m) => sum + m.spentEur, 0);
      return {
        settings: this.fairUseSettings,
        monthStart: Date.UTC(2026, 11, 1),
        spentEur,
        atCeiling: spentEur >= this.fairUseSettings.ceilingEur,
        total: members.length,
        held: everyone.filter(waits).length,
        from,
        members: members.slice(from, from + this.fairUsePage),
      };
    });
  }
  async setFairUse(token: string, input: unknown) {
    return this.#call(token, "setFairUse", [input], () => {
      const settings = FairUse.safeParse(input);
      if (!settings.success) return no("refused", "An allowance is from 0 to 1000 euros.");
      this.fairUseSettings = settings.data;
      return this.fairUseSettings;
    });
  }
  async setAllowance(token: string, id: string, eur: number) {
    return this.#call(token, "setAllowance", [id, eur], () => {
      const member = this.membersList.find((m) => m.id === id && m.state !== "leaving");
      if (!member) return no("missing", "no such member");
      if (!Number.isFinite(eur) || eur < 0 || eur > 1000)
        return no("refused", "An allowance is from 0 to 1000 euros a month.");
      const now = this.spend[id] ?? { allowanceEur: 10, spentEur: 0, level: "normal" as const };
      this.spend[id] = { ...now, allowanceEur: eur };
      return { allowanceEur: eur };
    });
  }
  async statistics(token: string, days: number) {
    return this.#call(token, "statistics", [days], () => this.#statistics(days));
  }
  async downloadStatistics(token: string, days: number) {
    return this.#call(token, "downloadStatistics", [days], () => this.#statistics(days));
  }
  #statistics(days: number): PortalStatistics {
    return (
      this.figures?.(days) ?? {
        days: [],
        closed: [],
        rolledAt: null,
        figures: {},
        before: null,
        month: { spentMicroEur: 0, ceilingMicroEur: 0 },
        groups: {
          everyone: null,
          months: [],
          hidden: 0,
          elsewhere: 0,
          cost: { members: 0, microEur: 0 },
        },
      }
    );
  }
  async integrations(token: string) {
    return this.#call(token, "integrations", [], () => this.services);
  }
  /** As the service does: only a service of the registry has a switch. */
  async setIntegration(token: string, id: string, on: boolean) {
    return this.#call(token, "setIntegration", [id, on], () => {
      const service = this.services.find((s) => s.id === id);
      if (!service) return no("missing", "no such service");
      service.on = on;
      return this.services;
    });
  }
  async health(token: string) {
    return this.#call(token, "health", [], () => this.keeper);
  }
  async letters(token: string) {
    return this.#call(token, "letters", [], () => this.letterList);
  }
  async resendLetters(token: string, kind: string) {
    return this.#call(token, "resendLetters", [kind], () => this.#answerLetters(kind));
  }
  async dropLetters(token: string, kind: string) {
    return this.#call(token, "dropLetters", [kind], () => {
      const there = this.letterList.find((letter) => letter.kind === kind);
      if (!there?.stuck) return no("missing", "None of that kind waits for you any more.");
      return this.#answerLetters(kind);
    });
  }
  #answerLetters(kind: string) {
    const there = this.letterList.find((letter) => letter.kind === kind);
    if (!there) return no("missing", "There are no messages of that kind any more.");
    this.letterList = this.letterList.filter((letter) => letter !== there);
    return { count: there.count };
  }
  async feeds(token: string) {
    return this.#call(token, "feeds", [], () => (this.feedsAway ? FEEDS_AWAY : this.feedList));
  }
  /** Whether the feeds Worker is away, as the service then answers. */
  feedsAway = false;
  #feed(id: string) {
    return this.feedList.find((feed) => feed.id === id);
  }
  async feed(token: string, id: string) {
    return this.#call(token, "feed", [id], () =>
      this.feedsAway ? FEEDS_AWAY : (this.#feed(id) ?? NO_FEED),
    );
  }
  async previewFeed(token: string, id: string, recipe: unknown) {
    return this.#call(token, "previewFeed", [id, recipe], () => {
      if (!this.#feed(id)) return NO_FEED;
      return (recipe as FeedRecipe).entry
        ? this.preview
        : no("refused", "A recipe needs an entry.");
    });
  }
  async changeFeed(token: string, id: string, input: { title: string; recipe: unknown }) {
    return this.#call(token, "changeFeed", [id, input], () => {
      const feed = this.#feed(id);
      if (!feed) return NO_FEED;
      const recipe = input.recipe as FeedRecipe;
      if (!recipe.entry) return no("refused", "A recipe needs an entry.");
      return Object.assign(feed, { title: input.title, recipe });
    });
  }
  async repairFeed(token: string, id: string) {
    return this.#call(token, "repairFeed", [id], () => {
      const feed = this.#feed(id);
      if (!feed) return NO_FEED;
      return { recipe: { ...feed.recipe, entry: "div.repaired" }, preview: this.preview };
    });
  }
  async setFeedPaused(token: string, id: string, paused: boolean) {
    return this.#call(token, "setFeedPaused", [id, paused], () => {
      const feed = this.#feed(id);
      return feed ? Object.assign(feed, { state: paused ? "paused" : "active" }) : NO_FEED;
    });
  }
  async runFeed(token: string, id: string) {
    return this.#call(token, "runFeed", [id], () => this.#feed(id) ?? NO_FEED);
  }
  async removeFeed(token: string, id: string) {
    return this.#call(token, "removeFeed", [id], () => {
      if (!this.#feed(id)) return NO_FEED;
      this.feedList = this.feedList.filter((feed) => feed.id !== id);
      return { ok: true } as const;
    });
  }
  /** What shared work holds; null when its Worker is away. Removed addresses, as they were typed. */
  shared: PortalSharedWork["figures"] | null = [
    { kind: "fetch", entries: 12, bytes: 3_400_000 },
    { kind: "extract", entries: 40, bytes: 1_250_000 },
    { kind: "transcript", entries: 3, bytes: 210_000 },
    { kind: "describe", entries: 7, bytes: 2_100 },
    { kind: "gist", entries: 0, bytes: 0 },
    { kind: "embed", entries: 0, bytes: 0 },
  ];
  async sharedWork(token: string) {
    return this.#call(token, "sharedWork", [], () =>
      this.shared ? { here: true, figures: this.shared } : { here: false, figures: [] },
    );
  }
  async setSharedRemoved(token: string, address: string, removed: boolean) {
    return this.#call(token, "setSharedRemoved", [address, removed], () => {
      if (!this.shared) return no("away", "Shared work does not answer. Try again later.");
      if (address.includes("?")) return no("refused", "Nothing is ever kept for this address.");
      return { removed: removed ? 2 : 0 };
    });
  }
  async repeatSharedRemovals(token: string) {
    return this.#call(token, "repeatSharedRemovals", [], () =>
      this.shared ? { told: 3 } : no("away", "Shared work does not answer. Try again later."),
    );
  }
  async models(token: string) {
    return this.#call(token, "models", [], () => this.settings);
  }
  async setModel(token: string, workload: string, setting: unknown) {
    return this.#call(token, "setModel", [workload, setting], () =>
      workload === "embed" && (setting as { dimensions?: number }).dimensions !== 1024
        ? no("refused", "the search index holds vectors of 1024 dimensions")
        : ({ ok: true } as const),
    );
  }
  async resetModel(token: string, workload: string) {
    return this.#call(token, "resetModel", [workload], () => ({ ok: true }) as const);
  }
  async tryWebSearch(token: string, query: string) {
    return this.#call(token, "tryWebSearch", [query], () =>
      query.length < 2
        ? no("refused", "give a query of 2 to 300 characters")
        : query === "fail"
          ? { provider: "exa", query, ok: false, results: [], error: "401 from the provider" }
          : {
              provider: "exa",
              query,
              ok: true,
              results: [{ url: "https://example.com/queues", title: "On queues" }],
              error: null,
            },
    );
  }
  async restartReembed(token: string) {
    return this.#call(token, "restartReembed", [], () => ({ ok: true }) as const);
  }
  async invites(token: string, from = 0, state: InviteFilter = "every") {
    return this.#call(token, "invites", [from, state], () => {
      const stateOf = (i: Invite): InviteFilter =>
        i.usedAt !== null
          ? "used"
          : i.revoked
            ? "withdrawn"
            : i.expiresAt <= Date.now()
              ? "expired"
              : "open";
      const asked = this.inviteList.filter((i) => state === "every" || stateOf(i) === state);
      return { invites: asked.slice(from, from + INVITES_PAGE), total: asked.length, from };
    });
  }
  /** One address of several, as the service answers it. */
  #invited(address: string, note?: string | null): InvitedAddress {
    if (!/^\S+@\S+\.\S+$/.test(address)) return { address, outcome: "wrong", link: null };
    if (this.inviteList.some((i) => i.email === address && !i.revoked && !i.usedAt))
      return { address, outcome: "known", link: null };
    if (this.membersList.length + this.inviteList.length >= this.memberLimits.memberCeiling)
      return { address, outcome: "full", link: null };
    const invite = this.#invite(address, note ?? null);
    return this.mail
      ? { address, outcome: "sent", link: null }
      : {
          address,
          outcome: "link",
          link: `https://members.test/register#invite=secret-${invite.id}`,
        };
  }
  #invite(email: string, note: string | null): Invite {
    const invite: Invite = {
      id: `inv-${this.#next++}`,
      note,
      email,
      sent: this.mail,
      invitedBy: "Owner",
      invitedById: "owner",
      createdAt: Date.now(),
      expiresAt: Date.now() + 14 * 86_400_000,
      usedAt: null,
      usedBy: null,
      usedById: null,
      revoked: false,
    };
    this.inviteList = [invite, ...this.inviteList];
    return invite;
  }
  async createInvites(token: string, input: { addresses: string[]; note?: string }) {
    return this.#call(token, "createInvites", [input], () =>
      input.addresses.length > INVITES_AT_ONCE
        ? no("refused", `Give from one to ${INVITES_AT_ONCE} addresses.`)
        : { invited: [...new Set(input.addresses)].map((to) => this.#invited(to, input.note)) },
    );
  }
  async resendInvite(token: string, id: string) {
    return this.#call(token, "resendInvite", [id], () => {
      const invite = this.inviteList.find((i) => i.id === id && !i.revoked && i.usedAt === null);
      if (!invite) return no("missing", "This invite is not open any more.");
      if (!this.mail) return no("away", "The message could not be sent just now.");
      invite.expiresAt = Date.now() + 14 * 86_400_000;
      return invite;
    });
  }
  async approveRequests(token: string, ids: string[]) {
    return this.#call(token, "approveRequests", [ids], () => {
      const asked = this.requestList.filter((r) => ids.includes(r.id));
      const invited = asked.map((r) => this.#invited(r.email));
      const made = new Set(
        invited.filter((i) => i.outcome === "sent" || i.outcome === "link").map((i) => i.address),
      );
      this.requestList = this.requestList.filter((r) => !made.has(r.email));
      return { invited, gone: ids.length - asked.length };
    });
  }
  async declineRequests(token: string, ids: string[]) {
    return this.#call(token, "declineRequests", [ids], () => {
      const before = this.requestList.length;
      this.requestList = this.requestList.filter((r) => !ids.includes(r.id));
      return { declined: before - this.requestList.length };
    });
  }
  /** As the service does: e-mailed when it has an address and the mail service takes it. */
  async createInvite(token: string, input: unknown) {
    return this.#call(token, "createInvite", [input], () => {
      const { note, email } = input as { note?: string; email?: string };
      if (email !== undefined && !/^\S+@\S+\.\S+$/.test(email))
        return no("refused", "invalid invite");
      if (email && this.inviteList.some((i) => i.email === email && !i.revoked && !i.usedAt))
        return no("taken", "This address already has an account or an open invite.");
      const sent = email !== undefined && this.mail;
      const invite: Invite = {
        id: `inv-${this.#next++}`,
        note: note ?? null,
        email: email ?? null,
        sent,
        invitedBy: "Owner",
        invitedById: "owner",
        createdAt: Date.now(),
        expiresAt: Date.now() + 14 * 86_400_000,
        usedAt: null,
        usedBy: null,
        usedById: null,
        revoked: false,
      };
      this.inviteList = [invite, ...this.inviteList];
      return {
        invite,
        link: sent ? null : `https://members.test/register#invite=secret-${invite.id}`,
      };
    });
  }
  async revokeInvite(token: string, id: string) {
    return this.#call(token, "revokeInvite", [id], () => {
      const invite = this.inviteList.find((i) => i.id === id);
      if (!invite) return no("missing", "no such invite");
      if (invite.usedAt !== null) return no("taken", "This invite has already been used.");
      invite.revoked = true;
      return invite;
    });
  }
  async requests(token: string) {
    return this.#call(token, "requests", [], () => ({
      open: this.requestsOpen,
      waiting: this.requestList,
      max: 100,
    }));
  }
  /** As the service does: an invite for the address, and the request is gone. */
  async approveRequest(token: string, id: string) {
    return this.#call(token, "approveRequest", [id], () => {
      const request = this.requestList.find((r) => r.id === id);
      if (!request)
        return no(
          "missing",
          "This request is gone: it was answered already, or it waited 90 days.",
        );
      if (request.known)
        return no(
          "taken",
          "This address already has an account or an open invite, so no invite was made. Decline the request.",
        );
      this.requestList = this.requestList.filter((r) => r.id !== id);
      const invite: Invite = {
        id: `inv-${this.#next++}`,
        note: null,
        email: request.email,
        sent: this.mail,
        invitedBy: "Owner",
        invitedById: "owner",
        createdAt: Date.now(),
        expiresAt: Date.now() + 14 * 86_400_000,
        usedAt: null,
        usedBy: null,
        usedById: null,
        revoked: false,
      };
      this.inviteList = [invite, ...this.inviteList];
      return {
        invite,
        link: this.mail ? null : `https://members.test/register#invite=secret-${invite.id}`,
      };
    });
  }
  async declineRequest(token: string, id: string) {
    return this.#call(token, "declineRequest", [id], () => {
      if (!this.requestList.some((r) => r.id === id))
        return no(
          "missing",
          "This request is gone: it was answered already, or it waited 90 days.",
        );
      this.requestList = this.requestList.filter((r) => r.id !== id);
      return { ok: true } as const;
    });
  }
  async setRequestsOpen(token: string, open: boolean) {
    return this.#call(token, "setRequestsOpen", [open], () => {
      this.requestsOpen = open;
      return { open };
    });
  }
  async ways(token: string) {
    return this.#call(token, "ways", [], () => ({ google: this.google }));
  }
  /** As the service does: never on where there is no client. */
  async setGoogle(token: string, on: boolean) {
    return this.#call(token, "setGoogle", [on], () => {
      if (on && this.google === "unset")
        return no("taken", "This environment has no Google client yet.");
      this.google = on ? "on" : "off";
      return { google: this.google };
    });
  }
  appVersions_: PortalAppVersions = {
    oldest: null,
    versions: [
      { version: "1.0 (12)", lastDay: Date.UTC(2026, 11, 31), most: 4 },
      { version: "unnamed", lastDay: Date.UTC(2026, 11, 20), most: 2 },
    ],
  };
  async appVersions(token: string) {
    return this.#call(token, "appVersions", [], () => this.appVersions_);
  }
  async setOldestApp(token: string, input: unknown) {
    return this.#call(token, "setOldestApp", [input], () => {
      const oldest = AppOldestInput.safeParse(input);
      if (!oldest.success) return no("refused", "Write a version as 1.2.");
      this.appVersions_ = { ...this.appVersions_, oldest: oldest.data };
      return { oldest: oldest.data };
    });
  }

  signUp_: PortalSignUp = {
    settings: { open: false, ceiling: 50, aDay: 20, allowanceEur: 1 },
    accounts: 2,
    sentToday: 3,
  };
  async signUp(token: string) {
    return this.#call(token, "signUp", [], () => this.signUp_);
  }
  async setSignUp(token: string, input: unknown) {
    return this.#call(token, "setSignUp", [input], () => {
      const settings = SignUpSettings.safeParse(input);
      if (!settings.success) return no("refused", "The number of accounts is from 0 to 10,000.");
      this.signUp_ = { ...this.signUp_, settings: settings.data };
      return settings.data;
    });
  }
  review_: PortalReview = { open: false };
  async review(token: string) {
    return this.#call(token, "review", [], () => this.review_);
  }
  async openReview(token: string) {
    return this.#call(token, "openReview", [], () => {
      this.review_ = { open: true, username: "app-review", openedAt: Date.UTC(2026, 11, 31) };
      return { username: "app-review", password: "shown-this-once" };
    });
  }
  async closeReview(token: string) {
    return this.#call(token, "closeReview", [], () => {
      if (!this.review_.open) return no("missing", "There is no way in to close.");
      this.review_ = { open: false };
      return { ok: true as const };
    });
  }
  async jobs(token: string) {
    return this.#call(token, "jobs", [], () => this.jobList);
  }
  async jobRuns(token: string, job: string, options: { failed?: boolean; before?: string } = {}) {
    return this.#call(token, "jobRuns", [job, options], () => {
      const state = this.jobList.find((j) => j.job === job);
      if (!state) return no("missing", "no such job");
      const all = (job === "periodicals" ? FEED_RUNS : [state.last]).filter((run) => run !== null);
      const runs = all.filter((run) => !options.failed || run.status === "failed");
      const from = options.before ? runs.findIndex((run) => run.id === options.before) + 1 : 0;
      const shown = runs.slice(from, from + 20);
      const last = from + 20 < runs.length ? shown.at(-1) : undefined;
      return { job: state.job, runs: shown, next: last?.id ?? null };
    });
  }
  async stores(token: string) {
    return this.#call(token, "stores", [], () => structuredClone(this.storeState));
  }
  /** As the service does: the admin's own library first, then a group of the others. */
  async askMoves(token: string, who: MovesAsked) {
    return this.#call(token, "askMoves", [who], () => {
      const state = this.storeState;
      if (who === "mine") {
        if (state.mine !== "shared") return { asked: 0 };
        state.mine = "moving";
        state.places.shared -= 1;
        state.places.moving += 1;
        state.open += 1;
        return { asked: 1 };
      }
      if (state.mine !== "own")
        return no("taken", "Your own library moves first: the others wait for it.");
      const asked = Math.min(MOVES_AT_ONCE, state.places.shared);
      state.places.shared -= asked;
      state.places.moving += asked;
      state.open += asked;
      return { asked };
    });
  }
  async dataRequests(token: string) {
    return this.#call(token, "dataRequests", [], () => this.dataRequestList);
  }
  async answerDataRequest(token: string, id: string, answer: string) {
    return this.#call(token, "answerDataRequest", [id, answer], () => {
      const request = this.dataRequestList.find((r) => r.id === id && r.answeredAt === null);
      if (!answer.trim()) return no("refused", "Write an answer of at most 4000 characters.");
      if (!request) return no("missing", "This request is gone or was answered already.");
      Object.assign(request, { answer, answeredAt: Date.now(), overdue: false });
      return { ok: true } as const;
    });
  }
  async reports(token: string) {
    return this.#call(token, "reports", [], () =>
      this.reportList.map(
        ({ itemError: _e, stages: _s, copy: _c, extraction: _x, text: _t, textCut: _u, ...row }) =>
          row,
      ),
    );
  }
  /** As the service does: the first read is when the member is shown it was opened. */
  messageList: PortalAnnouncements["sent"] = [
    {
      id: "msg-1",
      // The admin's own words, shown as text all the same.
      title: "Away on <b>Sunday</b>",
      words: "From ten to eleven.\nNothing is lost.",
      createdAt: T0,
      withdrawnAt: null,
    },
  ];
  /** As the service does: one a day at most, and one that is taken back loses its words. */
  async announcements(token: string) {
    return this.#call(token, "announcements", [], () => {
      const last = this.messageList.find((m) => m.withdrawnAt === null)?.createdAt ?? 0;
      return {
        sent: this.messageList,
        members: this.membersList.length,
        nextAt: last + 86_400_000 > Date.now() ? last + 86_400_000 : null,
      };
    });
  }
  async announce(token: string, input: unknown) {
    return this.#call(token, "announce", [input], () => {
      const body = AnnouncementInput.safeParse(input);
      if (!body.success) return no("refused", "Write a title and a message.");
      if (
        this.messageList.some(
          (m) => m.withdrawnAt === null && m.createdAt + 86_400_000 > Date.now(),
        )
      )
        return no("taken", "A message went less than a day ago.");
      const id = `msg-${this.#next++}`;
      this.messageList = [
        { id, ...body.data, createdAt: Date.now(), withdrawnAt: null },
        ...this.messageList,
      ];
      return { id };
    });
  }
  async withdrawAnnouncement(token: string, id: string) {
    return this.#call(token, "withdrawAnnouncement", [id], () => {
      const message = this.messageList.find((m) => m.id === id && m.withdrawnAt === null);
      if (!message) return no("missing", "This message was taken back already.");
      Object.assign(message, { withdrawnAt: Date.now(), title: "", words: "" });
      return { ok: true } as const;
    });
  }
  /** As the service does: the share ends with its answer. */
  async answerReport(token: string, id: string, input: unknown) {
    return this.#call(token, "answerReport", [id, input], () => {
      if (!ReportDone.safeParse(input).success) return no("refused", "Choose an answer.");
      if (!this.reportList.some((r) => r.id === id))
        return no("missing", "This page is not shared, or no longer.");
      this.reportList = this.reportList.filter((r) => r.id !== id);
      return { ok: true } as const;
    });
  }
  async report(token: string, id: string) {
    return this.#call(token, "report", [id], () => {
      const report = this.reportList.find((r) => r.id === id);
      if (!report) return no("missing", "This page is not shared, or no longer.");
      report.openedAt ??= Date.now();
      return report;
    });
  }
  async reportCopy(token: string, id: string) {
    return this.#call(token, "reportCopy", [id], () => {
      const report = this.reportList.find((r) => r.id === id);
      if (!report) return no("missing", "This page is not shared, or no longer.");
      if (!report.copy) return no("missing", "No copy of this page was kept.");
      return {
        contentType: report.copy.contentType,
        bytes: this.copyBytes.buffer.slice(0) as ArrayBuffer,
      };
    });
  }

  async runJob(token: string, job: string) {
    return this.#call(token, "runJob", [job], () => {
      const state = this.jobList.find((j) => j.job === job);
      if (!state) return no("missing", "no such job");
      if (state.active) return { busy: state.active };
      const run = {
        id: `run-${this.#next++}`,
        job: state.job,
        trigger: "admin" as const,
        by: "Owner",
        status: "queued" as const,
        result: null,
        error: null,
        queuedAt: Date.now(),
        startedAt: null,
        finishedAt: null,
      };
      state.active = run;
      return { run };
    });
  }
  /** As the service does: the name of an account is looked up as the log is read. */
  #log(): AuditEntry[] {
    return this.log.map((entry) => ({
      ...entry,
      about: entry.action.startsWith("member.")
        ? {
            id: entry.subject ?? "",
            name: this.membersList.find((m) => m.id === entry.subject)?.name ?? null,
          }
        : null,
    }));
  }
  async audit(token: string, before?: string, find: AuditFind = {}) {
    return this.#call(token, "audit", [before, find], () => ({
      entries: this.#log().filter(
        (entry) =>
          (!find.action || entry.action === find.action) &&
          (!find.admin || entry.adminId === find.admin) &&
          (!find.subject || entry.subject === find.subject) &&
          entry.at >= (find.from ?? 0) &&
          entry.at < (find.to ?? Number.POSITIVE_INFINITY),
      ),
      next: before ? null : "41",
      admins: [{ id: "owner", name: "Owner" }],
    }));
  }
  /** As the service does: the form's own values, or nothing is written. */
  async recordOutsideRead(token: string, reason: OutsideReason, store: OutsideStore) {
    return this.#call(token, "recordOutsideRead", [reason, store], () => {
      if (!OUTSIDE_REASONS.includes(reason) || !OUTSIDE_STORES.includes(store))
        return no("refused", "Choose what was read and why.");
      this.log = [
        {
          id: `outside-${this.log.length}`,
          at: Date.UTC(2026, 11, 20, 9),
          adminId: "admin",
          adminName: "Owner",
          via: "portal",
          action: "outside.read",
          subject: store,
          before: null,
          after: { reason },
        },
        ...this.log,
      ];
      return { ok: true as const };
    });
  }
}
