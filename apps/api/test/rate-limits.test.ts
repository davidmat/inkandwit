/**
 * Rate limits (milestone 19, criterion 17; decision 811): sign-in, registration, recovery, the
 * landing page's request form and saving refuse a caller who is past the limit. The limits are Workers
 * Rate Limiting bindings, which the test runtime counts for real, a minute at a time.
 *
 * A minute can turn in the middle of a test, and the count starts again when it does. So a test
 * that counts calls makes twice the limit and two more: the first `limit` calls are always let
 * through, and one of the two minutes those calls can fall in must hold more than the limit.
 */
import { env } from "cloudflare:test";
import type { AssistantCaller } from "@library/schema";
import { describe, expect, it } from "vitest";
import { AssistantService } from "../src/assistant-service";
import { listRequests } from "../src/invite-requests";
import { DAY_FULL, type Limit, TOO_MANY } from "../src/rate-limits";
import { newId, sha256Hex } from "../src/util";
import { googleEnv, person, StandInGoogle } from "./google";
import { call, createUser, settleBackground, testEnv, withPortalSetting } from "./helpers";

const LIMITS = {
  SIGN_IN_LIMIT: 20,
  REGISTER_LIMIT: 10,
  REQUEST_LIMIT: 3,
  RECOVER_LIMIT: 5,
  SAVE_LIMIT: 60,
  CHECK_LIMIT: 120,
  EXPORT_LIMIT: 30,
  DOOR_LIMIT: 60,
  WORK_LIMIT: 240,
};

/** An address no other test calls from (documentation range, RFC 5737 and 3849). */
let callers = 0;
const caller = () => `2001:db8::${(++callers).toString(16)}:${newId().slice(0, 4).toLowerCase()}`;
const from = (address: string | null): Record<string, string> =>
  address ? { "CF-Connecting-IP": address } : {};

/** The answers to twice the limit and two more of the same call. */
async function answers(limit: Limit, make: () => Promise<Response>): Promise<Response[]> {
  const all: Response[] = [];
  for (let i = 0; i < LIMITS[limit] * 2 + 2; i++) all.push(await make());
  return all;
}

/** Uses up what is left of a key's minute, without making the calls. */
async function useUp(limit: Limit, key: string) {
  for (let i = 0; i <= LIMITS[limit]; i++) if (!(await env[limit].limit({ key })).success) return;
}

/**
 * Waits for the next minute when this one is about to turn: the limiter counts by the clock's
 * minute, so calls that must fall in one minute begin with room for them.
 */
async function roomInTheMinute(room = 2_000) {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < room) await new Promise((resolve) => setTimeout(resolve, left + 100));
}

/**
 * What a door answers to a caller who is past the limit. Using the limit up and the call must
 * fall in one minute: were the minute to turn between them, the call would be let through, and
 * what it then did (an item saved, a round trip used) would stay, whatever a second try answers.
 * So it begins with room in the minute. The second try is for a machine that stood still for
 * longer than that room.
 */
async function pastLimit<T>(
  limit: Limit,
  key: string,
  door: () => Promise<T>,
  refused: (answer: T) => boolean,
) {
  await roomInTheMinute();
  let answer = await useUp(limit, key).then(door);
  if (!refused(answer)) answer = await useUp(limit, key).then(door);
  return answer;
}

const tooMany = async (response: Response) => {
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("60");
  expect(await response.json()).toEqual({ error: TOO_MANY });
};

describe("the limit on sign-in and registration", () => {
  const post = (path: string, address: string | null, body: unknown = {}) =>
    call(path, { method: "POST", body: JSON.stringify(body), headers: from(address) });

  it("refuses a caller's address past 20 sign-in calls in a minute, and no other caller", async () => {
    const address = caller();
    const all = await answers("SIGN_IN_LIMIT", () => post("/auth/sign-in/options", address));
    const statuses = all.map((response) => response.status);
    expect(statuses.slice(0, LIMITS.SIGN_IN_LIMIT)).toEqual(Array(LIMITS.SIGN_IN_LIMIT).fill(200));
    const refused = all.find((response) => response.status === 429);
    expect(refused).toBeDefined();
    if (refused) await tooMany(refused);
    // The second step of a sign-in and an address's confirmation count with the first.
    const verify = await pastLimit(
      "SIGN_IN_LIMIT",
      address,
      () => post("/auth/sign-in/verify", address, { challengeId: "none", response: {} }),
      (response) => response.status === 429,
    );
    expect(verify.status).toBe(429);
    const confirm = await pastLimit(
      "SIGN_IN_LIMIT",
      address,
      () => post("/auth/email/confirm", address, { token: "none" }),
      (response) => response.status === 429,
    );
    expect(confirm.status).toBe(429);
    // Another caller is served, and so is a call that did not come from the internet.
    expect((await post("/auth/sign-in/options", caller())).status).toBe(200);
    expect((await post("/auth/sign-in/options", null)).status).toBe(200);
  });

  it("refuses a caller's address past 10 registration calls in a minute, before the invite is read", async () => {
    const address = caller();
    const body = { token: "no-such-invite", name: "Nobody" };
    const all = await answers("REGISTER_LIMIT", () =>
      post("/auth/register/options", address, body),
    );
    const statuses = all.map((response) => response.status);
    // An invite that does not exist is answered as such while the caller is within the limit.
    expect(new Set(statuses.slice(0, LIMITS.REGISTER_LIMIT))).toEqual(new Set([403]));
    const refused = all.find((response) => response.status === 429);
    expect(refused).toBeDefined();
    if (refused) await tooMany(refused);
    const verify = await pastLimit(
      "REGISTER_LIMIT",
      address,
      () => post("/auth/register/verify", address, { challengeId: "none", response: {} }),
      (response) => response.status === 429,
    );
    expect(verify.status).toBe(429);
    expect((await post("/auth/register/options", caller(), body)).status).toBe(403);
    // Registration and sign-in are counted apart.
    expect((await post("/auth/sign-in/options", address)).status).toBe(200);
  });

  it("refuses a caller's address past 5 requests for a recovery link in a minute", async () => {
    const address = caller();
    // No account has this address: the answer is the same, and each request still counts.
    const body = { email: `nobody-${newId().slice(0, 8).toLowerCase()}@example.test` };
    const all = await answers("RECOVER_LIMIT", () => post("/auth/recover", address, body));
    await settleBackground();
    const statuses = all.map((response) => response.status);
    expect(statuses.slice(0, LIMITS.RECOVER_LIMIT)).toEqual(Array(LIMITS.RECOVER_LIMIT).fill(202));
    const refused = all.find((response) => response.status === 429);
    expect(refused).toBeDefined();
    if (refused) await tooMany(refused);
    expect((await post("/auth/recover", caller(), body)).status).toBe(202);
    await settleBackground();
  });
});

describe("the limit on signing in with Google", () => {
  const SETTING = "google_sign_in";
  const start = (address: string | null, body: unknown) =>
    call(
      "/auth/google/start",
      { method: "POST", body: JSON.stringify(body), headers: from(address) },
      googleEnv(),
    );

  it("counts its doors with sign-in, and a new account with Google as an account", async () => {
    const google = await StandInGoogle.open();
    await env.DB.prepare(
      "INSERT INTO portal_settings (key, value, updated_at) VALUES (?, '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1'",
    )
      .bind(SETTING, Date.now())
      .run();
    try {
      // What the sign-in card asks first, and the start of a round trip.
      const address = caller();
      const all = await answers("SIGN_IN_LIMIT", () =>
        call("/auth/ways", { headers: from(address) }, googleEnv()),
      );
      expect(all.slice(0, LIMITS.SIGN_IN_LIMIT).every((response) => response.status === 200)).toBe(
        true,
      );
      const refused = all.find((response) => response.status === 429);
      expect(refused).toBeDefined();
      if (refused) await tooMany(refused);
      const begun = await pastLimit(
        "SIGN_IN_LIMIT",
        address,
        () => start(address, { purpose: "sign-in" }),
        (response) => response.status === 429,
      );
      expect(begun.status).toBe(429);

      // The return from Google: a caller past the limit is sent back to the page with nothing
      // done, and the round trip is still there for the browser that began it.
      const other = caller();
      const started = await start(other, { purpose: "sign-in" });
      expect(started.status).toBe(200);
      const binder = /__Host-google=([^;]+)/.exec(started.headers.get("Set-Cookie") ?? "")?.[1];
      const returned = google.approve(
        ((await started.json()) as { url: string }).url,
        person("nobody"),
      );
      const comeBack = () =>
        call(
          `/auth/google/callback?state=${returned.state}&code=${returned.code}`,
          { headers: from(other), cookie: `__Host-google=${binder}` },
          googleEnv(),
        );
      const outcome = (response: Response) =>
        new URL(response.headers.get("Location") ?? "").searchParams.get("google");
      const late = await pastLimit(
        "SIGN_IN_LIMIT",
        other,
        comeBack,
        (response) => outcome(response) === "failed",
      );
      expect(late.status).toBe(302);
      expect(outcome(late)).toBe("failed");
      const kept = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM sign_in_flows WHERE state_hash = ?",
      )
        .bind(await sha256Hex(returned.state))
        .first<{ n: number }>();
      expect(kept?.n).toBe(1);

      // A new account with Google counts with the accounts made with a passkey, before the
      // invite is read.
      const third = caller();
      const body = { purpose: "register", token: "no-such-invite", name: "Nobody" };
      expect((await start(third, body)).status).toBe(403);
      const account = await pastLimit(
        "REGISTER_LIMIT",
        third,
        () => start(third, body),
        (response) => response.status === 429,
      );
      expect(account.status).toBe(429);
      // Sign-in with Google from that address is still served.
      expect((await start(third, { purpose: "sign-in" })).status).toBe(200);
    } finally {
      google.close();
      await env.DB.prepare("DELETE FROM portal_settings WHERE key = ?").bind(SETTING).run();
    }
  });
});

describe("the limit on the landing page's request form", () => {
  it("sends a caller past 3 requests in a minute back to try again, and stores nothing", async () => {
    await env.DB.prepare("DELETE FROM invite_requests").run();
    const address = caller();
    const send = (email: string, origin: string | null = address) => {
      const body = new URLSearchParams({ email }).toString();
      return call("/invite-requests", {
        method: "POST",
        body,
        headers: {
          Origin: env.SITE_ORIGIN,
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": String(body.length),
          ...from(origin),
        },
      });
    };
    const mails = Array.from(
      { length: LIMITS.REQUEST_LIMIT * 2 + 2 },
      (_, i) => `limit-${i}-${newId().toLowerCase()}@example.test`,
    );
    const pages: string[] = [];
    for (const email of mails) {
      const response = await send(email);
      expect(response.status).toBe(303);
      pages.push(new URL(response.headers.get("Location") ?? "").pathname);
    }
    expect(pages.slice(0, LIMITS.REQUEST_LIMIT)).toEqual(
      Array(LIMITS.REQUEST_LIMIT).fill("/requested"),
    );
    expect(pages).toContain("/request-again");
    // What was refused was not stored: as many wait as were told so.
    const stored = (await listRequests(env.DB)).waiting.map((request) => request.email);
    expect(stored.sort()).toEqual(mails.filter((_, i) => pages[i] === "/requested").sort());
    expect(stored.length).toBeLessThan(mails.length);
    // Another caller's request is taken.
    const other = await send(`other-${newId().toLowerCase()}@example.test`, caller());
    expect(new URL(other.headers.get("Location") ?? "").pathname).toBe("/requested");
    await env.DB.prepare("DELETE FROM invite_requests").run();
  });
});

/** Every door a save comes through, for a member with two suggestions waiting, one on a card. */
async function everyDoor(member: { id: string; cookie: string }) {
  const at = Date.now();
  const acquisition = newId();
  const carded = newId();
  const card = newId();
  const suggestion = (id: string, n: number) =>
    env.DB.prepare(
      `INSERT INTO acquisitions (id, user_id, url, reason, origin, state, created_at, updated_at)
       VALUES (?, ?, ?, 'Worth reading', 'web_search', 'pending', ?, ?)`,
    ).bind(id, member.id, `https://example.com/suggested-${n}-${id}`, at, at);
  // An entry of a periodical she follows, not saved yet: saving it would make a new item.
  const source = newId();
  const entry = newId();
  await env.DB.batch([
    suggestion(acquisition, 1),
    suggestion(carded, 2),
    env.DB.prepare(
      `INSERT INTO sources (id, user_id, kind, address, title, next_check_at, created_at, updated_at)
       VALUES (?, ?, 'rss', ?, 'A feed', 0, ?, ?)`,
    ).bind(source, member.id, `https://feeds.example/${source}.xml`, at, at),
    env.DB.prepare(
      `INSERT INTO entries (id, user_id, source_id, key, url, title, sort_at, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, 'k1', ?, 'A post', ?, ?, ?, ?)`,
    ).bind(
      entry,
      member.id,
      source,
      `https://example.com/entry-${entry}`,
      at,
      at + 86_400_000,
      at,
      at,
    ),
    env.DB.prepare(
      `INSERT INTO cards (id, user_id, kind, body, data, state, subject_type, subject_id, fades_at, created_at, updated_at)
       VALUES (?, ?, 'acquisition', 'Read this', '{}', 'new', 'acquisition', ?, ?, ?, ?)`,
    ).bind(card, member.id, carded, at + 86_400_000, at, at),
  ]);
  const pdf = "%PDF-1.4";
  const json =
    (path: string, body: unknown = {}) =>
    () =>
      call(path, { method: "POST", body: JSON.stringify(body), cookie: member.cookie });
  const doors: Record<string, () => Promise<Response>> = {
    "a save": json("/items", { url: "https://example.com/one-more" }),
    "an upload": () =>
      call("/uploads?name=paper.pdf", {
        method: "POST",
        body: pdf,
        cookie: member.cookie,
        headers: { "Content-Type": "application/pdf", "Content-Length": String(pdf.length) },
      }),
    "an entry saved": json(`/entries/${entry}/save`),
    "a suggestion accepted": json(`/acquisitions/${acquisition}/accept`),
    "a suggestion's card accepted": json(`/cards/${card}/act`, { action: "accept" }),
    "a save by a tool in the page": json("/webmcp/items", { url: "https://example.com/tool" }),
  };
  // A connected assistant's saves are the member's too.
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} };
  const service = new AssistantService(ctx as unknown as ExecutionContext, testEnv);
  const who: AssistantCaller = { userId: member.id, clientId: "c", clientName: "Claude" };
  const tools: Record<string, () => Promise<object>> = {
    save: () => service.save(who, { url: "https://example.com/assistant" }),
    acceptAcquisition: () => service.acceptAcquisition(who, { acquisitionId: acquisition }),
    saveEntry: () => service.saveEntry(who, { entryId: entry }),
  };
  const count = async (sql: string) =>
    (
      await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
        .bind(member.id)
        .first<{ n: number }>()
    )?.n;
  return { doors, tools, count, acquisition, entry, service, who };
}

describe("the limit on saving", () => {
  const save = (cookie: string, url = "https://example.com/saved-in-a-hurry") =>
    call("/items", { method: "POST", body: JSON.stringify({ url }), cookie });

  it("refuses a member past 60 saves in a minute, and no other member", async () => {
    const member = await createUser("Saves a lot");
    const all = await answers("SAVE_LIMIT", () => save(member.cookie));
    const statuses = all.map((response) => response.status);
    expect(statuses.slice(0, LIMITS.SAVE_LIMIT).every((status) => status < 300)).toBe(true);
    const refused = all.find((response) => response.status === 429);
    expect(refused).toBeDefined();
    if (refused) await tooMany(refused);
    // A request that is no save is not counted and not refused.
    expect((await call("/items", { cookie: member.cookie })).status).toBe(200);
    // The limit is the member's own.
    const other = await createUser("Saves one");
    expect((await save(other.cookie)).status).toBeLessThan(300);
  });

  it("holds at every door a save comes through", async () => {
    const member = await createUser("Every door");
    const { doors, tools, count } = await everyDoor(member);
    for (const [name, door] of Object.entries(doors)) {
      const response = await pastLimit(
        "SAVE_LIMIT",
        member.id,
        door,
        (answer) => answer.status === 429,
      );
      expect(response.status, name).toBe(429);
      expect(response.headers.get("Retry-After"), name).toBe("60");
    }

    for (const [name, tool] of Object.entries(tools)) {
      const answer = await pastLimit(
        "SAVE_LIMIT",
        member.id,
        tool,
        (given) => "error" in given && given.error === TOO_MANY,
      );
      expect(answer, name).toEqual({ error: TOO_MANY });
    }

    // Nothing of it was saved or accepted.
    expect(await count("items WHERE user_id = ?")).toBe(0);
    expect(await count("acquisitions WHERE user_id = ? AND state = 'pending'")).toBe(2);
    expect(await count("cards WHERE user_id = ? AND state = 'new'")).toBe(1);
  });
});

describe("the check of links before a save", () => {
  // Add reads the pasted links for the member (decision 851). Each link counts against a limit of
  // its own, so checking never uses up the allowance for saving; it makes no item, so the day's
  // limit is not its business.
  it("is refused past its own limit, counted per link, and leaves saving alone", async () => {
    const member = await createUser("Checks links");
    const check = () =>
      call("/links/check", {
        method: "POST",
        body: JSON.stringify({ urls: ["http://127.0.0.1/feed"] }),
        cookie: member.cookie,
      });
    const response = await pastLimit("CHECK_LIMIT", member.id, check, (r) => r.status === 429);
    await tooMany(response);
    expect((await env.SAVE_LIMIT.limit({ key: member.id })).success).toBe(true);
    // A look for a site's sources reads pages too, on the same allowance (decision 1010).
    const look = await call("/sources/discover", {
      method: "POST",
      body: JSON.stringify({ kind: "feed", settings: { address: "http://127.0.0.1/" } }),
      cookie: member.cookie,
    });
    await tooMany(look);
  });
});

describe("the day's limit on saving", () => {
  // Fair use (criterion 13, decision 840): the admin's number of saves a member makes in a day,
  // counted in the database, beside the minute's limit above.
  const save = (cookie: string, n: number) =>
    call("/items", {
      method: "POST",
      body: JSON.stringify({ url: `https://example.com/of-the-day-${n}` }),
      cookie,
    });

  it("refuses a member's saves past the day's number, for good, and no other member's", async () => {
    const member = await createUser("Saves all day");
    const other = await createUser("Saves one");
    await withPortalSetting("daily_saves", "2", async () => {
      expect((await save(member.cookie, 1)).status).toBeLessThan(300);
      expect((await save(member.cookie, 2)).status).toBeLessThan(300);
      const refused = await save(member.cookie, 3);
      // Not 429: sent again today it would be refused again, and hold back what waits behind it.
      expect(refused.status).toBe(403);
      expect(refused.headers.get("Retry-After")).toBeNull();
      expect(await refused.json()).toEqual({ error: DAY_FULL });
      expect(DAY_FULL).not.toMatch(/\d/);
      // Reading goes on, and the limit is the member's own.
      expect((await call("/items", { cookie: member.cookie })).status).toBe(200);
      expect((await save(other.cookie, 1)).status).toBeLessThan(300);
    });
    // Yesterday's saves count no more.
    await env.DB.prepare(
      "UPDATE usage SET created_at = created_at - 86400000 WHERE user_id = ? AND workload = 'save'",
    )
      .bind(member.id)
      .run();
    await withPortalSetting("daily_saves", "2", async () => {
      expect((await save(member.cookie, 4)).status).toBeLessThan(300);
    });
  });

  it("counts a save whose item was deleted for good the same day", async () => {
    const member = await createUser("Saves and deletes");
    await withPortalSetting("daily_saves", "2", async () => {
      for (const n of [1, 2]) {
        const saved = await save(member.cookie, 10 + n);
        expect(saved.status).toBeLessThan(300);
        const { id } = (await saved.json()) as { id: string };
        // To Deleted, and from there for good: no row of the item is left.
        expect(
          (await call(`/items/${id}`, { method: "DELETE", cookie: member.cookie })).status,
        ).toBe(204);
        expect(
          (await call(`/items/${id}?permanently=true`, { method: "DELETE", cookie: member.cookie }))
            .status,
        ).toBe(204);
      }
      const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
        .bind(member.id)
        .first<{ n: number }>();
      expect(left?.n).toBe(0);
      // The day's two saves were made all the same.
      const refused = await save(member.cookie, 13);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: DAY_FULL });
    });
    // What was booked costs nothing and moves nobody's month.
    const booked = await env.DB.prepare(
      "SELECT COUNT(*) AS n, COALESCE(SUM(cost_micro_eur), 0) AS cost FROM usage WHERE user_id = ? AND workload = 'save'",
    )
      .bind(member.id)
      .first<{ n: number; cost: number }>();
    expect(booked).toEqual({ n: 2, cost: 0 });
  });

  it("holds at every door a save comes through", async () => {
    const member = await createUser("Every door, all day");
    const { doors, tools, count } = await everyDoor(member);
    await withPortalSetting("daily_saves", "0", async () => {
      for (const [name, door] of Object.entries(doors)) {
        const response = await door();
        expect(response.status, name).toBe(403);
        expect(await response.json(), name).toEqual({ error: DAY_FULL });
      }
      for (const [name, tool] of Object.entries(tools))
        expect(await tool(), name).toEqual({ error: DAY_FULL });
    });
    // Nothing of it was saved or accepted, and a suggestion that was refused can be taken again.
    expect(await count("items WHERE user_id = ?")).toBe(0);
    expect(await count("acquisitions WHERE user_id = ? AND state = 'pending'")).toBe(2);
    expect(await count("cards WHERE user_id = ? AND state = 'new'")).toBe(1);
    expect(await count("entries WHERE user_id = ? AND item_id IS NOT NULL")).toBe(0);
    expect(await count("usage WHERE user_id = ? AND workload = 'save'")).toBe(0);
    const tomorrow = await doors["a suggestion accepted"]?.();
    expect(tomorrow?.status).toBe(201);
  });

  it("answers a save of something already kept with its item, past the day's number too", async () => {
    const member = await createUser("Saves it twice");
    const { doors, tools, count, acquisition, entry, service, who } = await everyDoor(member);
    const url = "https://example.com/kept-already";
    // The entry and the suggestion lead to the page she is about to save.
    await env.DB.batch([
      env.DB.prepare("UPDATE entries SET url = ? WHERE user_id = ? AND id = ?").bind(
        url,
        member.id,
        entry,
      ),
      env.DB.prepare("UPDATE acquisitions SET url = ? WHERE user_id = ? AND id = ?").bind(
        url,
        member.id,
        acquisition,
      ),
    ]);
    const post = (path: string, body: unknown = {}) =>
      call(path, { method: "POST", body: JSON.stringify(body), cookie: member.cookie });
    await withPortalSetting("daily_saves", "1", async () => {
      const first = await post("/items", { url });
      expect(first.status).toBe(202);
      const { id } = (await first.json()) as { id: string };
      // The day's one save is made: something new is refused at every door,
      expect((await doors["a save"]?.())?.status).toBe(403);
      expect(await tools.save?.()).toEqual({ error: DAY_FULL });
      // and the page she keeps is answered as on any day, whichever door asks: it makes no item
      // and costs nothing, so an offline save sent again is never dropped as refused.
      const again = await post("/items", { url });
      expect(again.status).toBe(202);
      expect(await again.json()).toMatchObject({ id });
      const byTool = await post("/webmcp/items", { url });
      expect(byTool.status).toBe(200);
      expect(await byTool.json()).toMatchObject({ item: { id }, existing: true });
      expect(await service.save(who, { url })).toMatchObject({ itemId: id, alreadySaved: true });
      const fromEntry = await post(`/entries/${entry}/save`);
      expect(fromEntry.status).toBe(200);
      expect(await fromEntry.json()).toMatchObject({ itemId: id });
      expect(await service.saveEntry(who, { entryId: entry })).toEqual({
        itemId: id,
        alreadySaved: true,
      });
      const accepted = await post(`/acquisitions/${acquisition}/accept`);
      expect(accepted.status).toBe(201);
      expect(await accepted.json()).toMatchObject({ itemId: id });
    });
    // One item, booked once.
    expect(await count("items WHERE user_id = ?")).toBe(1);
    expect(await count("usage WHERE user_id = ? AND workload = 'save'")).toBe(1);
  });
});
