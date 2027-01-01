-- Migration 0081: an explanation of a link names no text by a letter (decision 1853, #1041).
-- The prompt called the highlight "A" and the other texts "B0" to "B5", and some explanations kept
-- those names. What is not surely such a name is left as it is. Written again with words; a mark in front (char 30) says which, for the change log.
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
  -- Both labels are there, in a form the prompt's answers had.
  AND explanation GLOB '*B[0-5]*'
  AND (
    explanation GLOB 'A *' OR explanation GLOB 'A[''’]s *' OR explanation GLOB '*[Pp]assage A[ ''’]*'
    OR explanation GLOB '*[Hh]ighlight A[ ''’]*' OR explanation GLOB 'B[0-5]* A[ ''’]*'
    OR explanation GLOB 'Both A *' OR explanation GLOB 'While A *' OR explanation GLOB 'Where A *'
  )
  -- "A" at the start is the article unless a verb follows: "A later study contradicts B0".
  AND (explanation NOT GLOB 'A *' OR substr(explanation, 3, instr(substr(explanation, 3) || ' ', ' ') - 1) IN (
    'and', 'is', 'has', 'does', 'states', 'says', 'argues', 'claims', 'describes', 'defines', 'gives',
    'shows', 'supports', 'backs', 'contradicts', 'disputes', 'extends', 'explains', 'reports', 'notes',
    'presents', 'provides', 'offers', 'asserts', 'suggests', 'recommends', 'warns', 'illustrates',
    'exemplifies', 'applies', 'introduces', 'uses', 'makes', 'builds', 'adds', 'identifies', 'highlights'))
  AND explanation NOT GLOB '*[.!?] A *'
  -- A name that only looks like a label: "B12", "the B2 visa", "vitamin A".
  AND explanation NOT GLOB '*B[0-5][0-9A-Za-z]*' AND explanation NOT GLOB '*[0-9A-Za-z]B[0-5]*'
  AND explanation NOT GLOB '*[Tt]he B[0-5]*' AND explanation NOT GLOB '* a B[0-5]*'
  AND explanation NOT GLOB '*[Vv]itamin*';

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
