/**
 * Figures as the daily roll-up would hold them (`apps/api/src/statistics.ts`), for the portal's
 * tests and pictures. They come from a fixed seed, so a day's numbers are the same on every run
 * and whatever period is asked for.
 */
import {
  APP_FIGURES,
  CAPACITY_TABLES,
  type Integration,
  integrationFigures,
  JOB_NAMES,
  type PortalGroup,
  type PortalGroups,
  type PortalStatistics,
  STAT_CAPACITY,
  STAT_DAYS_MAX,
  tableFigures,
} from "@library/schema";

const DAY_MS = 86_400_000;

/** A small fixed random source (mulberry32): the same numbers on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Ninety days of figures ending on the day of `at`, cut to the last `days`. */
export function demoStatistics(days: number, at: number): PortalStatistics {
  const span = Math.min(STAT_DAYS_MAX, Math.max(1, Math.trunc(days) || 1));
  const today = at - (at % DAY_MS);
  const first = today - (STAT_DAYS_MAX - 1) * DAY_MS;
  const random = seeded(19);
  // The jobs' own, drawn once for each of them: a new job then changes no other figure.
  const jobRandom = seeded(23);
  const all: Record<string, number[]> = {};
  const set = (name: string, day: number, value: number) => {
    all[name] ??= new Array<number>(STAT_DAYS_MAX).fill(0);
    (all[name] as number[])[day] = Math.max(0, Math.round(value));
  };

  let members = 3;
  let items = 812;
  let pages = 118;
  for (let day = 0; day < STAT_DAYS_MAX; day++) {
    // Today is under way: about four tenths of a day's work is counted so far.
    const part = day === STAT_DAYS_MAX - 1 ? 0.4 : 1;
    const weekend = [0, 6].includes(new Date(first + day * DAY_MS).getUTCDay()) ? 0.55 : 1;
    const joined = members < 12 && random() < 0.11 ? 1 : 0;
    members += joined;
    const active = Math.max(1, Math.round(members * (0.35 + 0.45 * random()) * weekend));
    const saved = Math.round(active * (1.2 + 3.2 * random()) * weekend * part);
    const highlights = Math.round(saved * 1.4 * random());
    const revised = Math.round(2 + 9 * random() * part);
    items += saved;
    pages += Math.round(revised * 0.12);
    set("members", day, members);
    set("members.joined", day, joined);
    set("members.active", day, Math.max(1, Math.round(active * (part < 1 ? 0.7 : 1))));
    if (day === 61) set("members.removed", day, 1);
    set("items", day, items);
    // Measured, not counted: the database grows with the items, and so do the vectors.
    set(STAT_CAPACITY.database, day, items * 212_000);
    set(STAT_CAPACITY.feeds, day, 4_200_000 + day * 1_000);
    set(STAT_CAPACITY.vectors, day, items * 2 + pages);
    set(STAT_CAPACITY.backlog, day, day % 9 === 0 ? 3 : 0);
    // No draw from `random()` here: the figures after this line keep the numbers they had.
    set(STAT_CAPACITY.backlogPeak, day, 4 + ((day * 7) % 31));
    CAPACITY_TABLES.forEach((table, index) => {
      const names = tableFigures(table);
      set(names.rows, day, Math.round((items * (index === 2 ? 68 : 3)) / (index + 1)));
      set(names.bytes, day, Math.round((items * 150_000) / (index + 1) ** 2));
      set(names.weighed, day, 1);
    });
    set(`${APP_FIGURES.prefix}${day < 60 ? "1.0 (12)" : "1.1 (20)"}`, day, Math.min(active, 4));
    set("items.saved", day, saved);
    set("highlights.made", day, highlights);
    set("notes.written", day, 3 * random() * part);
    set("pages", day, pages);
    set("pages.revised", day, revised);
    set("bytes", day, items * 612_000);
    set("cards.posted", day, active * 0.9 * part);
    const asked = Math.round(active * 1.1 * random() * part);
    set("chat.asked", day, asked);

    // The pipeline: every save is fetched and read; some are transcribed or watched.
    const blocked = saved > 6 && random() < 0.45 ? 1 : 0;
    const unreachable = saved > 3 && random() < 0.2 ? 1 : 0;
    const refused = random() < 0.08 ? 1 : 0;
    const read = saved - blocked - unreachable;
    const spoken = Math.round(read * 0.12);
    const stages: [string, number, number, number][] = [
      ["snapshot", read, 2_100 + 900 * random(), blocked + unreachable],
      ["extract", read, 380 + 160 * random(), 0],
      ["transcribe", spoken, 48_000 + 20_000 * random(), 0],
      ["enrich", read - refused, 9_400 + 3_000 * random(), refused],
      ["connect", read + highlights, 2_700 + 800 * random(), 0],
      ["visual", Math.round(read * 0.05), 71_000 + 15_000 * random(), 0],
    ];
    for (const [stage, done, each, failed] of stages) {
      set(`pipeline.${stage}.done`, day, done);
      set(`pipeline.${stage}.timed`, day, done);
      set(`pipeline.${stage}.ms`, day, Math.max(0, done) * each);
      set(`pipeline.${stage}.failed`, day, failed);
    }
    set("failures.blocked", day, blocked);
    set("failures.fetch", day, unreachable);
    set("failures.model", day, refused);

    // The Librarian's and the Publicist's runs.
    const runs: [string, number][] = [
      ["review", members * part],
      ["periodicals", members * 2 * part],
      ["discover", members * 0.5 * part],
      ["chat", asked],
      ["compile", revised * 0.6],
      ["upkeep", members * 0.3 * part],
      ["pitches", new Date(first + day * DAY_MS).getUTCDay() === 1 ? members * part : 0],
      ["references", highlights * 0.2],
    ];
    let ran = 0;
    for (const [kind, count] of runs) {
      set(`runs.${kind}`, day, count);
      ran += Math.round(count);
    }
    set("runs.all.failed", day, random() < 0.12 ? 1 : 0);
    set("runs.all.ms", day, ran * (38_000 + 12_000 * random()));
    set("runs.all.calls", day, ran * 4.6);

    // What was booked, in millionths of a euro.
    const booked: [string, number, number][] = [
      ["summarise", read - refused, 2_600],
      ["decide", read * 4, 110],
      ["relate", highlights * 0.4, 1_900],
      ["embed", read * 3 + highlights, 9],
      ["agent", ran * 4.6, 7_800],
      ["transcribe", spoken, 31_000],
      ["watch", read * 0.05, 44_000],
      ["websearch", Math.round(members * 0.5 * part) * 3, 4_600],
      ["describe", highlights * 0.1, 1_200],
    ];
    for (const [workload, calls, each] of booked) {
      set(`calls.${workload}`, day, calls);
      set(`spend.${workload}`, day, Math.round(calls) * each);
      set(`timed.${workload}`, day, calls);
      set(`ms.${workload}`, day, Math.round(calls) * (workload === "decide" ? 700 : 6_300));
    }
    set("transcribe.seconds", day, spoken * (540 + 900 * random()));
    const reads = Math.round(saved * 0.08);
    const posts = reads * (2 + Math.round(4 * random()));
    set("calls.x", day, reads);
    set("x.posts", day, posts);
    set("spend.x", day, posts * 4_600);
    // Now and then the app brings an old Article up to date by itself: nobody's save.
    if (day % 9 === 4) {
      set("upkeep.x.reads", day, 1);
      set("upkeep.x.posts", day, 3);
      set("upkeep.x.spend", day, 3 * 4_600);
    }
    // What the integrations gateway counts for each service: its calls, the failed among them
    // and the time they took. A read of X is about three requests. No number here is random, so
    // the figures above stay what they were.
    const called: [Integration, number, number, number][] = [
      ["x", reads * 3 + (day % 9 === 4 ? 3 : 0), day % 23 === 7 ? 1 : 0, 420],
      ["websearch", Math.round(members * 0.5 * part) * 3, day % 31 === 12 ? 1 : 0, 1_350],
      ["rendering", Math.round(saved * 0.3), blocked, 4_800],
      ["transcripts", spoken + Math.round(read * 0.05), 0, 52_000],
    ];
    for (const [id, calls, failed, each] of called) {
      const names = integrationFigures(id);
      set(names.calls, day, calls);
      set(names.failed, day, Math.min(calls, failed));
      set(names.ms, day, calls * each);
    }

    // The schedule runs every quarter of an hour.
    const turns = Math.round(96 * part);
    for (const job of JOB_NAMES) {
      const failed = job === "periodicals" && jobRandom() < 0.05 ? 1 : 0;
      set(`jobs.${job}.ok`, day, turns - failed);
      set(`jobs.${job}.failed`, day, failed);
      set(
        `jobs.${job}.ms`,
        day,
        turns * (job === "periodicals" ? 2_400 : 260) * (0.8 + jobRandom()),
      );
    }
  }

  const from = STAT_DAYS_MAX - span;
  const figures: Record<string, number[]> = {};
  for (const [name, values] of Object.entries(all)) {
    const shown = values.slice(from);
    if (shown.some((value) => value !== 0)) figures[name] = shown;
  }
  /** The days before, where the ninety there are reach so far back. */
  const before = (): PortalStatistics["before"] =>
    from < span
      ? null
      : {
          sums: Object.fromEntries(
            Object.entries(all).map(([name, values]) => [
              name,
              values.slice(from - span, from).reduce((sum, value) => sum + value, 0),
            ]),
          ),
          members: all.members?.[from - 1] ?? 0,
        };
  return {
    days: Array.from({ length: span }, (_, i) => first + (from + i) * DAY_MS),
    closed: Array.from({ length: span }, (_, i) => i < span - 1),
    rolledAt: at - 12 * 60_000,
    figures,
    before: before(),
    month: { spentMicroEur: 41_300_000, ceilingMicroEur: 150_000_000 },
    groups: demoGroups(at),
  };
}

/** Two months of members: one that went on for seven weeks and one that has just begun. */
export function demoGroups(at: number): PortalGroups {
  const day = new Date(at);
  const month = (back: number) => Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - back, 1);
  const group = (month: number, members: number, active: number[], open: number): PortalGroup => ({
    month,
    members,
    gone: month === 0 || members > 10 ? 1 : 0,
    weeks: active.map((n, k) => ({
      members,
      ended: k < active.length - open,
      active: n,
      librarian: Math.round(n * 0.6),
      encyclopedia: Math.round(n * 0.4),
    })),
    firsts: {
      save: members - 1,
      highlight: Math.round(members * 0.7),
      page: Math.round(members * 0.6),
      question: Math.round(members * 0.5),
    },
  });
  return {
    everyone: group(0, 22, [20, 15, 12, 10, 9, 8, 8], 2),
    months: [group(month(0), 8, [7, 5], 2), group(month(1), 14, [13, 10, 8, 7, 7, 6, 6], 1)],
    hidden: 1,
    elsewhere: 0,
    cost: { members: 17, microEur: 9_860_000 },
  };
}
