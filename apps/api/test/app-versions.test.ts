/**
 * The versions of the iPhone app (decisions 1391 and 1392): what each request says of itself, who
 * is told to update, and the day's count of members on each version. And what went wrong in the
 * app (decision 1390), which is told by names and by nothing else.
 */
import { env } from "cloudflare:test";
import { APP_FIGURES } from "@library/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_HEADER,
  appVersion,
  countVersion,
  forgetOldest,
  isOlder,
  portalAppVersions,
} from "../src/app-versions";
import { rollUp } from "../src/statistics";
import { sha256Hex } from "../src/util";
import { call, createUser, withPortalSetting } from "./helpers";

const DAY = 86_400_000;
const KEY = "app_oldest_ios";

async function appToken(userId: string): Promise<string> {
  const token = `app.${crypto.randomUUID()}`;
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, client, created_at, expires_at) VALUES (?, ?, 'app', ?, ?)",
  )
    .bind(await sha256Hex(token), userId, Date.now(), Date.now() + DAY)
    .run();
  return token;
}

const asApp = (token: string, version: string | null, path = "/me", init: RequestInit = {}) =>
  call(path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(version ? { [APP_HEADER]: `ios ${version}` } : {}),
    },
  });

const oldest = (value: string, during: () => Promise<void>) =>
  withPortalSetting(KEY, value, async () => {
    forgetOldest();
    await during();
  }).finally(forgetOldest);

afterEach(forgetOldest);

describe("the version an app says it is", () => {
  it("is read from one header, and from nothing that is not one", () => {
    expect(appVersion("ios 1.0 (12)")).toBe("1.0 (12)");
    for (const header of [undefined, "", "1.0 (12)", "ios 1.0", "ios My diary (1)", "mac 1.0 (1)"])
      expect(appVersion(header)).toBeNull();
  });

  it("comes before another by its numbers, then by its build", () => {
    expect(isOlder("1.9 (50)", "1.10")).toBe(true);
    expect(isOlder("1.0 (12)", "1.0 (13)")).toBe(true);
    expect(isOlder("1.0 (13)", "1.0 (13)")).toBe(false);
    expect(isOlder("1.0 (1)", "1.0")).toBe(false);
    expect(isOlder("1.0.1 (1)", "1.0 (90)")).toBe(false);
    expect(isOlder("2.0 (1)", "1.9.9 (400)")).toBe(false);
  });
});

describe("the oldest version served", () => {
  it("tells an older app to update, before its change is made, and takes it back after", async () => {
    const ada = await createUser();
    const token = await appToken(ada.id);
    await oldest("1.1", async () => {
      expect((await asApp(token, "1.0 (12)")).status).toBe(426);
      expect((await asApp(token, "1.0 (12)", "/saves", { method: "POST" })).status).toBe(426);
      expect((await asApp(token, "1.1 (20)")).status).toBe(200);
      // One from before versions were told knows no such answer, and a browser sends no version.
      expect((await asApp(token, null)).status).toBe(200);
      expect((await call("/me", { cookie: ada.cookie })).status).toBe(200);
    });
    // The same session, with no new sign-in.
    expect((await asApp(token, "1.0 (12)")).status).toBe(200);
  });

  it("lets an older app end its session", async () => {
    const token = await appToken((await createUser()).id);
    await oldest("9.0", async () => {
      const ended = await asApp(token, "1.0 (12)", "/app/sessions", { method: "DELETE" });
      expect(ended.status).toBe(204);
    });
  });

  it("shuts nobody out with a setting it cannot read", async () => {
    const token = await appToken((await createUser()).id);
    await oldest("soon", async () => {
      expect((await asApp(token, "1.0 (12)")).status).toBe(200);
    });
  });
});

describe("the members on each version", () => {
  // Days of this test's own: the files share one database.
  const day = Date.UTC(2019, 4, 6);
  const figures = async (of: number) =>
    Object.fromEntries(
      (
        await env.DB.prepare(
          "SELECT metric, value FROM stat_days WHERE day = ? AND metric LIKE 'app.ios.%'",
        )
          .bind(of)
          .all<{ metric: string; value: number }>()
      ).results.map(({ metric, value }) => [metric, value]),
    );

  it("are counted once a day for each version, whatever they ask and on however many phones", async () => {
    const [ada, ben] = [await createUser(), await createUser()];
    const [phone, tablet, his] = [
      await appToken(ada.id),
      await appToken(ada.id),
      await appToken(ben.id),
    ];
    await Promise.all(
      [1, 2, 3].map((n) => countVersion(env.DB, ada.id, phone, "1.0 (12)", day + n)),
    );
    await countVersion(env.DB, ada.id, tablet, "1.0 (12)", day + 5);
    await countVersion(env.DB, ben.id, his, "1.0 (12)", day + 6);
    await countVersion(env.DB, ben.id, await appToken(ben.id), null, day + 7);
    expect(await figures(day)).toEqual({ "app.ios.1.0 (12)": 2, "app.ios.unnamed": 1 });
    await countVersion(env.DB, ada.id, phone, "1.1 (20)", day + DAY);
    expect(await figures(day + DAY)).toEqual({ "app.ios.1.1 (20)": 1 });

    // The day is counted again from the tables, and this is in none of them.
    await rollUp(env.DB, day);
    expect(await figures(day)).toEqual({ "app.ios.1.0 (12)": 2, "app.ios.unnamed": 1 });
    expect((await portalAppVersions(env.DB, day + DAY)).versions).toEqual([
      { version: "1.1 (20)", lastDay: day + DAY, most: 1 },
      { version: "unnamed", lastDay: day, most: 1 },
      { version: "1.0 (12)", lastDay: day, most: 2 },
    ]);
  });

  it("fill a day with so many names and no more, whatever an app says it is", async () => {
    const at = day + 9 * DAY;
    const ada = await createUser();
    await env.DB.batch(
      Array.from({ length: APP_FIGURES.most }, (_, n) =>
        env.DB.prepare("INSERT INTO stat_days (day, metric, value) VALUES (?, ?, 1)").bind(
          at,
          `app.ios.1.${n} (1)`,
        ),
      ),
    );
    await countVersion(env.DB, ada.id, await appToken(ada.id), "9.9 (1)", at);
    await countVersion(env.DB, ada.id, await appToken(ada.id), "9.8 (1)", at);
    await countVersion(env.DB, ada.id, await appToken(ada.id), "1.3 (1)", at);
    const found = await figures(at);
    expect(Object.keys(found)).toHaveLength(APP_FIGURES.most + 1);
    expect(found).toMatchObject({ "app.ios.other": 2, "app.ios.1.3 (1)": 2 });
  });

  it("are counted from what the app asks, and not from the web app", async () => {
    const ada = await createUser();
    const token = await appToken(ada.id);
    await call("/me", { cookie: ada.cookie });
    const version = `7.${Math.floor(Math.random() * 9000)} (1)`;
    expect((await asApp(token, version)).status).toBe(200);
    await vi.waitFor(async () =>
      expect(
        await env.DB.prepare("SELECT value FROM stat_days WHERE metric = ?")
          .bind(`app.ios.${version}`)
          .first("value"),
      ).toBe(1),
    );
  });
});

describe("what went wrong in the app", () => {
  it("is logged by its names, a place there is not as other, and never with words", async () => {
    const token = await appToken((await createUser()).id);
    const fault = {
      kind: "answer",
      place: "GET /items/{id}",
      frame: "",
      version: "1.0",
      build: "12",
    };
    const say = (...faults: unknown[]) =>
      asApp(token, "1.0 (12)", "/app-faults", {
        method: "POST",
        body: JSON.stringify({ faults }),
      });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await say(fault, { ...fault, place: "GET /diary" })).status).toBe(204);
      for (const part of [
        { kind: "diary" },
        { place: "GET /items/My diary" },
        { frame: "my diary" },
        { version: "mine" },
        { build: "x" },
      ])
        expect((await say({ ...fault, ...part })).status).toBe(400);
      expect((await say()).status).toBe(400);
      expect((await say(...Array.from({ length: 21 }, () => fault))).status).toBe(400);
      expect(logged.mock.calls.map(([line]) => line)).toEqual([
        {
          message: "The iPhone app: answer at GET /items/{id}",
          "event.name": "app.error",
          ...fault,
        },
        {
          message: "The iPhone app: answer at other",
          "event.name": "app.error",
          ...fault,
          place: "other",
        },
      ]);
    } finally {
      logged.mockRestore();
    }
  });
});
