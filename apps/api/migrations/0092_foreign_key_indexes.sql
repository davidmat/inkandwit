-- A row is deleted only once nothing points at it, and SQLite looks for that by itself (0060): in
-- every table that can, and through all of it where no index begins with the column (#829,
-- decision 1517). `scripts/foreign-keys.test.ts` fails on a foreign key that comes without one.
CREATE INDEX snapshots_item_fk ON snapshots(item_id);
CREATE INDEX highlights_item_fk ON highlights(item_id);
CREATE INDEX notes_item_fk ON notes(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX collection_items_item_fk ON collection_items(item_id);
CREATE INDEX collection_items_collection_fk ON collection_items(collection_id);
CREATE INDEX IF NOT EXISTS item_tags_item_fk ON item_tags(item_id);
CREATE INDEX IF NOT EXISTS item_topics_item_fk ON item_topics(item_id);
CREATE INDEX reports_item_fk ON reports(item_id);
CREATE INDEX entries_item_fk ON entries(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX acquisitions_item_fk ON acquisitions(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX pages_item_fk ON pages(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX pages_topic_fk ON pages(topic_id) WHERE topic_id IS NOT NULL;
CREATE INDEX drafts_pitch_fk ON drafts(pitch_id) WHERE pitch_id IS NOT NULL;
CREATE INDEX page_links_source_fk ON page_links(source_page_id);
CREATE INDEX page_links_target_fk ON page_links(target_page_id);
CREATE INDEX page_comments_page_fk ON page_comments(page_id);
CREATE INDEX users_invite_fk ON users(invite_id) WHERE invite_id IS NOT NULL;

-- Whether an address is in the library already, asked for each link beside a new highlight (#831).
CREATE INDEX items_user_url ON items(user_id, url);
