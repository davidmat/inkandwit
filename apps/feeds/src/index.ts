/**
 * The feeds Worker (docs/generated-feeds.md; issue #154): feeds for pages that have none. The
 * public side serves them and nothing else; making and managing them goes through `FeedsService`.
 */
import { cleanLogs } from "@library/schema/logs";
import { writeAtom, writeJsonFeed } from "@library/sources/recipe";
import { Hono } from "hono";
import { runDue } from "./run";
import { feedById, resting, written } from "./store";

export { FeedsService } from "./service";

/** A read is noted this often at most: what matters is whether a feed is read at all. */
const NOTE_READ_MS = 3600_000;

// No line of the log names a page or quotes a text (decision 1271).
cleanLogs();

const app = new Hono<{ Bindings: Env }>();

app.use("*", async (c, next) => {
  await next();
  // Unlisted: a feed is for who has its address, never for a search engine.
  c.res.headers.set("X-Robots-Tag", "noindex");
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  c.res.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  c.res.headers.set("Strict-Transport-Security", "max-age=31536000");
});

app.get("/health", (c) =>
  c.json({ ok: true, service: "feeds", environment: c.env.ENVIRONMENT, commit: c.env.COMMIT }),
);

app.get("/:file{[0-9a-f]{32}\\.(?:atom|json)}", async (c) => {
  const [id = "", format = ""] = c.req.param("file").split(".");
  const row = await feedById(c.env.DB, id);
  if (!row) return c.text("There is no such feed.", 404);
  const at = Date.now();
  if (row.last_read_at === null || row.last_read_at < at - NOTE_READ_MS)
    await c.env.DB.prepare(
      // A feed that rested is due at once.
      "UPDATE feeds SET last_read_at = ?1, next_run_at = CASE WHEN ?2 THEN ?1 ELSE next_run_at END WHERE id = ?3",
    )
      .bind(at, resting(row, at) ? 1 : 0, id)
      .run();
  const etag = `"${format}-${row.changed_at}"`;
  const headers = { ETag: etag, "Cache-Control": "public, max-age=300" };
  const known = c.req.header("If-None-Match")?.split(",") ?? [];
  if (known.some((tag) => tag.trim().replace(/^W\//, "") === etag))
    return c.body(null, 304, headers);
  const feed = await written(c.env.DB, row, c.env.FEEDS_ORIGIN);
  const self = `${feed.id}.${format}`;
  return format === "atom"
    ? c.body(writeAtom(feed, self), 200, {
        ...headers,
        "Content-Type": "application/atom+xml; charset=utf-8",
      })
    : c.body(writeJsonFeed(feed, self), 200, {
        ...headers,
        "Content-Type": "application/feed+json; charset=utf-8",
      });
});

app.notFound((c) => c.text("Not found.", 404));

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env) {
    const { read, dropped } = await runDue(env.DB, Date.now());
    console.log("feeds", { read, dropped });
  },
};
