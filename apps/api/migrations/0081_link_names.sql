-- Migration 0081: an explanation of a link names no text by a letter (decision 1853, #1041).
-- The prompt called the highlight "A" and the other texts "B0" to "B5", and some explanations kept
-- those names. Written again with words; a mark in front (char 30) says which, for the change log.
UPDATE links SET explanation = char(30) || trim(
  replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
    ' ' || explanation || ' ',
    'passage A ', 'A '),
    'Passage A ', 'A '),
    'highlight A ', 'A '),
    'passage A''s ', 'A''s '),
    'Passage A''s ', 'A''s '),
    'passage B', 'B'),
    'Passage B', 'B'),
    'highlight B', 'B'),
    'Highlight B', 'B'),
    'item B', 'B'),
    ' A ', ' the highlight '),
    ' A''s ', ' the highlight''s '),
    ' A’s ', ' the highlight’s '),
    ' A, ', ' the highlight, '),
    'B0', 'the other text'),
    'B1', 'the other text'),
    'B2', 'the other text'),
    'B3', 'the other text'),
    'B4', 'the other text'),
    'B5', 'the other text'))
WHERE deleted_at IS NULL AND source_type = 'highlight'
  AND (' ' || explanation GLOB '* A *' OR ' ' || explanation GLOB '* A[''’]s *')
  AND explanation GLOB '*B[0-5]*';

UPDATE links SET explanation = char(30) || upper(substr(explanation, 2, 1)) || substr(explanation, 3),
  updated_at = unixepoch() * 1000
WHERE explanation GLOB char(30) || '*';

INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
SELECT user_id, 'link', id, 'upsert',
  json_object('explanation', substr(explanation, 2), 'updatedAt', updated_at), updated_at
FROM links WHERE explanation GLOB char(30) || '*';

UPDATE links SET explanation = substr(explanation, 2) WHERE explanation GLOB char(30) || '*';

-- Two texts that differ and agree were filed as a contradiction.
UPDATE relation_types SET definition = 'A and B make claims about the same thing that cannot both be true; a contrast or a difference both could agree on is not one'
WHERE id = 'rel-contradicts';
