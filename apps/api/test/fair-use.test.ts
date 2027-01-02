/**
 * Fair use (milestone 19, criterion 13; decisions 767 and 840). The admin sets what each member
 * may use in a month; the Librarian does less as a member's spend passes 80%, 100% and 200% of it,
 * and everyone's spend together has a ceiling. Saving, reading and search by keyword always go on,
 * and a member is told one thing only: that the Librarian is resting, and until when.
 */
import { env } from "cloudflare:test";
import { BudgetRefused, monthStart, nextMonthStart } from "@library/ai";
import {
  FAIR_USE_DEFAULTS,
  ItemContent,
  ItemEnrichment,
  LinkList,
  Membership,
  SearchResponse,
} from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { modelsFor } from "../src/ai";
import {
  fairUse,
  fairUseLevel,
  holdXPosts,
  librarianRest,
  NEW_MEMBER_ALLOWANCE_SQL,
  restingWords,
} from "../src/fair-use";
import { Ledger } from "../src/ledger";
import { recoverStalledJobs, STALLED_AFTER_MS } from "../src/pipeline";
import {
  call,
  createUser,
  drainQueue,
  queued,
  resetModels,
  testEnv,
  withPortalSetting,
} from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";
import type { FakeGateway } from "./models";

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

const ALLOWANCE = 10_000_000;

/** Sets the member's allowance to 10 euros and books `share` of it as spent this month. */
async function spend(userId: string, share: number) {
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = ? WHERE id = ?").bind(
      ALLOWANCE,
      userId,
    ),
    env.DB.prepare(
      "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'relate', 'optional', 0, 0, ?, ?)",
    ).bind(crypto.randomUUID(), userId, Math.round(ALLOWANCE * share), Date.now()),
  ]);
}

const everyone = async () =>
  (
    await env.DB.prepare("SELECT micro_eur FROM spend_months WHERE month = ?")
      .bind(monthStart(Date.now()))
      .first<{ micro_eur: number }>()
  )?.micro_eur ?? 0;

const membership = async (cookie: string) =>
  Membership.parse(await (await call("/membership", { cookie })).json());

const enrichmentOf = async (cookie: string, item: string) =>
  ItemEnrichment.parse(await (await call(`/items/${item}/enrichment`, { cookie })).json());

const PAGE_A = article("Link rot", [
  "Archiving a snapshot of every saved page matters, because half of all cited links stop working.",
  "What was read once should still be there when it is looked for again years later.",
]);
const PAGE_B = article("Archives", [
  "Archiving a snapshot of every saved page is the defence against link rot in a library.",
  "An archive keeps what its reader cared about, whatever happens to the site it came from.",
]);

describe("fair use", () => {
  it("books every call to its member and to the month, and only that member's calls count", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const before = await everyone();
    await saveAndProcess(alice.cookie, "https://example.com/a", PAGE_A);
    const { results } = await env.DB.prepare(
      "SELECT workload, SUM(cost_micro_eur) AS cost FROM usage WHERE user_id = ? GROUP BY workload",
    )
      .bind(alice.id)
      .all<{ workload: string; cost: number }>();
    expect(results.map((row) => row.workload)).toEqual(
      expect.arrayContaining(["decide", "embed", "summarise"]),
    );
    const cost = results.reduce((sum, row) => sum + row.cost, 0);
    expect(cost).toBeGreaterThan(0);
    // The month's total for everyone grew by exactly what her calls cost.
    expect((await everyone()) - before).toBe(cost);
    expect(await fairUseLevel(env.DB, alice.id)).toBe("normal");
    const bobs = await env.DB.prepare("SELECT COUNT(*) AS n FROM usage WHERE user_id = ?")
      .bind(bob.id)
      .first<{ n: number }>();
    expect(bobs?.n).toBe(0);
    expect((await membership(alice.cookie)).rest).toBeNull();
  });

  it("at 80% the Librarian's own initiatives wait: no escalation, no links, no concept pages", async () => {
    const { id, cookie } = await createUser();
    const first = await saveAndProcess(cookie, "https://example.com/a", PAGE_A);
    const second = await saveAndProcess(cookie, "https://example.com/b", PAGE_B);
    await spend(id, 0.8);
    expect(await fairUseLevel(env.DB, id)).toBe("reduced");
    // Nothing a member would notice yet: the Librarian is not resting.
    expect((await membership(cookie)).rest).toBeNull();

    const models = await modelsFor(env, id, gateway.runner);
    await expect(
      models.chat("relate", [{ role: "user", content: "hi" }], "optional", { maxTokens: 100 }),
    ).rejects.toThrow(BudgetRefused);
    await expect(
      models.chat("summarise", [{ role: "user", content: "hi" }], "standard", { maxTokens: 100 }),
    ).resolves.toBeTypeOf("string");

    const before = gateway.calls.length;
    await highlightPassage(cookie, first, "Archiving a snapshot of every saved page matters");
    const { highlight } = await highlightPassage(
      cookie,
      second,
      "Archiving a snapshot of every saved page is the defence",
    );
    const links = LinkList.parse(
      await (await call(`/highlights/${highlight.id}/links`, { cookie })).json(),
    );
    expect(links.links).toEqual([]);
    // Highlights were still embedded for search (standard), and nothing optional was called.
    const after = gateway.calls.slice(before);
    expect(after.map((c) => c.workload)).toEqual(["embed", "embed"]);

    // Enrichment of a new save still runs in full, with an uncertain answer kept rather than escalated.
    gateway.answers.queue = { noul: 0.55 };
    const third = await saveAndProcess(cookie, "https://example.com/c", PAGE_A);
    expect((await enrichmentOf(cookie, third)).summary).not.toBeNull();
    expect(
      gateway.calls.filter(
        (c) => c.workload === "summarise" && JSON.stringify(c.body).includes("bounded questions"),
      ),
    ).toEqual([]);
  });

  it("at 100% work on request waits, new saves are still summarised, and search goes by keyword", async () => {
    const { id, cookie } = await createUser();
    await spend(id, 1);
    expect(await fairUseLevel(env.DB, id)).toBe("essential-only");
    const item = await saveAndProcess(cookie, "https://example.com/a", PAGE_A);

    // A save is still summarised: the summary is essential (decision 230).
    expect((await enrichmentOf(cookie, item)).summary).not.toBeNull();
    expect(gateway.summaries()).toHaveLength(1);
    expect(gateway.callsFor("decide")).toHaveLength(1);
    expect(gateway.callsFor("embed")).toHaveLength(1);

    const search = SearchResponse.parse(
      await (await call("/search?q=archiving", { cookie })).json(),
    );
    expect(search.meaning).toBe(false);
    expect(search.results.map((r) => r.id)).toEqual([item]);
    expect(gateway.callsFor("embed")).toHaveLength(1); // the query was not embedded

    // A question to the Librarian waits, and the member is told one thing: until when.
    const asked = await call("/chat", {
      method: "POST",
      cookie,
      body: JSON.stringify({ body: "What did I save about archiving?" }),
    });
    expect(asked.status).toBe(429);
    const until = nextMonthStart(Date.now());
    expect(await asked.json()).toEqual({ error: restingWords(until) });
    expect((await membership(cookie)).rest).toEqual({ until });
    expect(restingWords(Date.UTC(2027, 0, 1))).toBe(
      "The Librarian is resting until 1 January. Saving, reading and search go on as always.",
    );
  });

  it("at 200% the summary of a new save waits, and is written once the month has turned", async () => {
    const { id, cookie } = await createUser();
    await spend(id, 2);
    expect(await fairUseLevel(env.DB, id)).toBe("resting");
    // No post is read from X for a resting account: its saves of X links read the page.
    expect(await holdXPosts(env.DB, id, 10)).toBeNull();

    // Saving and reading go on: the page is kept and can be read, at no cost.
    const item = await saveAndProcess(cookie, "https://example.com/a", PAGE_A);
    const content = ItemContent.parse(
      await (await call(`/items/${item}/content`, { cookie })).json(),
    );
    expect(JSON.stringify(content.blocks)).toContain("Archiving a snapshot of every saved page");
    expect((await enrichmentOf(cookie, item)).summary).toBeNull();
    expect(gateway.calls).toEqual([]);
    // Search by keyword finds it.
    const search = SearchResponse.parse(
      await (await call("/search?q=archiving", { cookie })).json(),
    );
    expect(search.results.map((r) => r.id)).toEqual([item]);

    // The summary waits, queued and with no try counted, however often the sweep comes by.
    const job = () =>
      env.DB.prepare(
        "SELECT status, attempts FROM jobs WHERE user_id = ? AND item_id = ? AND stage = 'enrich'",
      )
        .bind(id, item)
        .first<{ status: string; attempts: number }>();
    const waiting = await job();
    expect(waiting).toMatchObject({ status: "queued", attempts: 0 });
    const age = () =>
      env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE user_id = ? AND stage = 'enrich'")
        .bind(Date.now() - STALLED_AFTER_MS - 1000, id)
        .run();
    await age();
    await recoverStalledJobs(testEnv);
    expect(queued.filter((message) => message.userId === id)).toEqual([]);
    expect(await job()).toEqual(waiting);

    // The month turns: what was spent is last month's, and the sweep queues the summary.
    await env.DB.prepare("UPDATE usage SET created_at = ? WHERE user_id = ?")
      .bind(monthStart(Date.now()) - 1, id)
      .run();
    expect(await fairUseLevel(env.DB, id)).toBe("normal");
    await age();
    await recoverStalledJobs(testEnv);
    expect(queued).toContainEqual({ stage: "enrich", userId: id, itemId: item });
    await drainQueue();
    expect((await enrichmentOf(cookie, item)).summary).not.toBeNull();
    expect((await membership(cookie)).rest).toBeNull();
  });

  it("at the ceiling for everyone, every account behaves as at 100%", async () => {
    const { id, cookie } = await createUser();
    expect(await fairUseLevel(env.DB, id)).toBe("normal");
    const month = monthStart(Date.now());
    const add = (microEur: number) =>
      env.DB.prepare(
        "INSERT INTO spend_months (month, micro_eur) VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET micro_eur = micro_eur + excluded.micro_eur",
      )
        .bind(month, microEur)
        .run();
    // The first whole euro above what everyone spent so far: one more euro reaches it.
    const ceiling = Math.floor((await everyone()) / 1_000_000) + 1;
    await withPortalSetting("spend_ceiling_eur", String(ceiling), async () => {
      // Short of the ceiling nothing changes.
      expect(await fairUseLevel(env.DB, id)).toBe("normal");
      await add(1_000_000);
      try {
        // A member who spent nothing: work on request waits, and a new save is still summarised.
        expect(await fairUseLevel(env.DB, id)).toBe("essential-only");
        expect((await membership(cookie)).rest).toEqual({ until: nextMonthStart(Date.now()) });
        const models = await modelsFor(env, id, gateway.runner);
        await expect(
          models.chat("summarise", [{ role: "user", content: "hi" }], "standard", {
            maxTokens: 100,
          }),
        ).rejects.toThrow(BudgetRefused);
        const item = await saveAndProcess(cookie, "https://example.com/ceiling", PAGE_A);
        expect((await enrichmentOf(cookie, item)).summary).not.toBeNull();
        // Past twice its own allowance an account still rests: the ceiling makes nothing better.
        const other = await createUser();
        await spend(other.id, 2);
        expect(await fairUseLevel(env.DB, other.id)).toBe("resting");
      } finally {
        await add(-1_000_000);
      }
    });
    expect(await fairUseLevel(env.DB, id)).toBe("normal");
  });

  it("starts again each calendar month", async () => {
    const { id } = await createUser();
    await env.DB.prepare(
      "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'relate', 'optional', 0, 0, ?, ?)",
    )
      .bind(crypto.randomUUID(), id, 60_000_000, Date.UTC(2026, 10, 30, 23, 0))
      .run();
    const at = (clock: number) => new Ledger(env.DB, id, { clock: () => clock }).level();
    expect(await at(Date.UTC(2026, 10, 30, 23, 30))).toBe("essential-only");
    expect(await at(Date.UTC(2026, 11, 1, 0, 30))).toBe("normal");
    expect(await librarianRest(env.DB, id, Date.UTC(2026, 10, 30, 23, 30))).toEqual({
      until: Date.UTC(2026, 11, 1),
    });
  });

  it("never refuses the admin's change of embedding model, and still books it", async () => {
    const { id } = await createUser();
    await spend(id, 2);
    const exempt = new Ledger(env.DB, id, { exempt: true });
    expect(await exempt.admit("embed", "standard")).toBe(true);
    expect(await new Ledger(env.DB, id).admit("embed", "essential")).toBe(false);
    const before = await everyone();
    await exempt.record("embed", "standard", { input: 10, output: 0 }, 1234, {
      model: "a-model",
      ms: 12,
      fallback: false,
    });
    expect((await everyone()) - before).toBe(1234);
  });

  it("gives a new account the admin's allowance, and none of it to an account with no allowance", async () => {
    const allowance = async () =>
      (
        await env.DB.prepare(`SELECT ${NEW_MEMBER_ALLOWANCE_SQL} AS allowance`).first<{
          allowance: number;
        }>()
      )?.allowance;
    expect(FAIR_USE_DEFAULTS).toEqual({
      newMemberAllowanceEur: 10,
      ceilingEur: 150,
      dailySaves: 300,
      dailyXPosts: 200,
      storageGb: 10,
    });
    expect(await allowance()).toBe(FAIR_USE_DEFAULTS.newMemberAllowanceEur * 1_000_000);
    await withPortalSetting("new_member_allowance_eur", "2.5", async () => {
      expect(await allowance()).toBe(2_500_000);
      expect((await fairUse(env.DB)).newMemberAllowanceEur).toBe(2.5);
    });
    // An allowance of nothing: everything that costs waits from the first day.
    const { id } = await createUser();
    await env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 0 WHERE id = ?")
      .bind(id)
      .run();
    expect(await fairUseLevel(env.DB, id)).toBe("resting");
  });
});
