import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("bindings", () => {
  it("has D1 with every migration applied", async () => {
    const { results } = await env.DB.prepare("SELECT name FROM d1_migrations ORDER BY id").all<{
      name: string;
    }>();
    expect(results.map((row) => row.name)).toEqual([
      "0001_init.sql",
      "0002_accounts_and_items.sql",
      "0003_reading_and_highlights.sql",
      "0004_item_types_and_collections.sql",
      "0005_enrichment_search_links.sql",
      "0006_media_and_documents.sql",
      "0007_periodicals.sql",
      "0008_librarian.sql",
      "0009_publicist.sql",
      "0010_mcp.sql",
      "0011_admin_ai_settings.sql",
      "0012_assistant_sign_in.sql",
      "0013_capture_links.sql",
      "0014_invites_from_admin.sql",
      "0015_shelves.sql",
      "0016_encyclopedia.sql",
      "0017_chat_and_cards.sql",
      "0018_media_captures.sql",
      "0019_run_scores.sql",
      "0020_bench.sql",
      "0021_acquisition_claims.sql",
      "0030_owner_memories.sql",
      "0032_job_runs.sql",
      "0033_encyclopedia_retake.sql",
      "0034_feed_reader.sql",
      "0035_published_on.sql",
      "0036_recall.sql",
      "0037_idempotency.sql",
      "0038_page_style.sql",
      "0039_push.sql",
      "0040_passkey_invites.sql",
      "0041_extension_sessions.sql",
      "0042_x_captures.sql",
      "0043_expiry_indexes.sql",
      "0044_reembed_progress.sql",
      "0045_forgotten_memory_undo.sql",
      "0046_admin_portal.sql",
      "0047_members.sql",
      "0048_email_and_invites.sql",
      "0049_invite_requests.sql",
      "0050_recovery_links.sql",
      "0051_google_sign_in.sql",
      "0052_fair_use.sql",
      "0053_statistics.sql",
      "0054_integrations.sql",
      "0055_reports.sql",
      "0056_storage.sql",
      "0057_seen.sql",
      "0059_unrendered_captures.sql",
      "0060_retention.sql",
      "0061_data_requests.sql",
      "0062_media_places.sql",
      "0063_indexes_for_size.sql",
      "0064_statistics_by_day.sql",
      "0065_again.sql",
      "0066_recovery_hold.sql",
      "0067_reads_for_size.sql",
      "0068_origin.sql",
      "0069_place_at.sql",
      "0070_periodicals_on_the_phone.sql",
      "0071_member_store.sql",
      "0072_stat_stores.sql",
      "0073_report_marks.sql",
      "0074_store_moves.sql",
      "0075_stat_groups.sql",
      "0076_sign_up.sql",
      "0077_app_versions.sql",
      "0078_flags_set_at.sql",
      "0079_run_cache.sql",
      "0080_x_read_short.sql",
      "0081_assistant_connections.sql",
      "0082_portal_finds.sql",
      "0083_link_names.sql",
      "0084_source_pages_in_search.sql",
      "0085_passages.sql",
      "0086_collections_set_at.sql",
      "0087_feed_readings_and_sites.sql",
      "0088_chat_answers.sql",
      "0089_pages_checked.sql",
      "0090_set_by.sql",
      "0091_items_purging.sql",
      "0092_foreign_key_indexes.sql",
      "0093_search_entries.sql",
      "0094_usage_model.sql",
      "0095_snapshot_hash.sql",
      "0096_x_reading.sql",
      "0097_unused_tables_empty.sql",
      "0098_search_entries_again.sql",
      "0099_invites_listed.sql",
      "0100_report_answers.sql",
      "0101_announcements.sql",
      "0102_unused_tables_drop.sql",
    ]);
  });

  it("has an R2 bucket for snapshots", async () => {
    await env.SNAPSHOTS.put("probe", "ok");
    expect(await (await env.SNAPSHOTS.get("probe"))?.text()).toBe("ok");
  });

  it("has a queue producer for the ingestion pipeline", async () => {
    await env.INGEST.send({ probe: true });
  });

  it("has a Vectorize binding", () => {
    expect(env.VECTORS).toBeDefined();
  });
});
