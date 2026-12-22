-- Retention (milestone 20, criteria 1 to 4; decisions 961 to 964). The `retention` step deletes
-- what is past its period on every run of the schedule, and looks for it by its age, whoever's it
-- is. Without these indexes each look would read a whole table, every fifteen minutes.

-- What is deleted by its age.
CREATE INDEX events_age ON events(created_at);
CREATE INDEX usage_age ON usage(created_at);
CREATE INDEX run_scores_age ON run_scores(finished_at);
CREATE INDEX activities_age ON activities(created_at);
CREATE INDEX cards_age ON cards(updated_at);
CREATE INDEX page_revisions_age ON page_revisions(created_at);
CREATE INDEX idempotency_keys_created ON idempotency_keys(created_at);

-- A thing's rows in the change log, which go with it. The log was only ever read by its cursor.
CREATE INDEX changes_entity ON changes(user_id, entity, entity_id);
-- What was done to a thing: these lines go with it too.
CREATE INDEX activities_target ON activities(user_id, target_id);

-- What was deleted in the app and waits its days. Partial: most rows never are.
CREATE INDEX items_deleted ON items(user_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX links_deleted ON links(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX concept_page_highlights_deleted ON concept_page_highlights(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX page_links_deleted ON page_links(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX item_tags_deleted ON item_tags(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX item_topics_deleted ON item_topics(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX collection_items_deleted ON collection_items(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX page_comments_deleted ON page_comments(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX drafts_deleted ON drafts(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX pitches_deleted ON pitches(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX cards_deleted ON cards(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX bulletin_entries_deleted ON bulletin_entries(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX owner_memories_deleted ON owner_memories(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX notes_deleted ON notes(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX highlights_deleted ON highlights(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX acquisitions_deleted ON acquisitions(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX entries_deleted ON entries(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX sources_deleted ON sources(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX pages_deleted ON pages(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX page_kinds_deleted ON page_kinds(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX collections_deleted ON collections(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX tags_deleted ON tags(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX topics_deleted ON topics(deleted_at) WHERE deleted_at IS NOT NULL;

-- A row is deleted only once nothing points at it, and SQLite looks for that by itself too.
CREATE INDEX item_tags_tag_fk ON item_tags(tag_id);
CREATE INDEX item_topics_topic_fk ON item_topics(topic_id);
CREATE INDEX acquisitions_highlight_fk ON acquisitions(highlight_id);
CREATE INDEX acquisitions_entry_fk ON acquisitions(entry_id);
CREATE INDEX recall_highlight_id_fk ON recall(highlight_id);
CREATE INDEX concept_page_highlights_highlight_fk ON concept_page_highlights(highlight_id);

-- When a kept X post was last checked for an item that still holds it. A kept post nobody holds
-- any more is deleted.
ALTER TABLE x_captures ADD COLUMN looked_at INTEGER;
CREATE INDEX x_captures_looked ON x_captures(looked_at);
