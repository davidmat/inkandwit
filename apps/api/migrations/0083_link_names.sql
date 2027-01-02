-- Migration 0083: an explanation of a link names no text by a letter (decision 1853, #1041).
-- The prompt called the highlight "A" and the other texts "B0" to "B5", and some explanations kept
-- those names. What is not surely such a name is left as it is. Written again with words; a mark
-- in front (char 30) says which, for the steps after it and the change log.
UPDATE links SET explanation = char(30) || ' ' || explanation || ' '
WHERE deleted_at IS NULL AND source_type = 'highlight'
  -- Both labels are there, in a form the prompt's answers had.
  AND explanation GLOB '*B[0-5]*'
  AND (
    explanation GLOB 'A *' OR explanation GLOB 'A[''’]s *' OR explanation GLOB '*[Pp]assage A[ ''’,.;]*'
    OR explanation GLOB '*[Hh]ighlight A[ ''’,.;]*' OR explanation GLOB 'B[0-5]* A[ ''’,.;]*'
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
  AND explanation NOT GLOB '*[Vv]itamin*'
  AND explanation NOT GLOB '*passage A[0-9A-Za-z]*' AND explanation NOT GLOB '*highlight A[0-9A-Za-z]*'
  AND explanation NOT GLOB '*item A[0-9A-Za-z]*' AND explanation NOT GLOB '*page A[0-9A-Za-z]*'
  AND explanation NOT GLOB '*text A[0-9A-Za-z]*'
  -- The end of a longer word: "in this context B1", "the homepage B0".
  AND explanation NOT GLOB '*[A-Za-z-]text [AB]*' AND explanation NOT GLOB '*[A-Za-z-]page [AB]*'
  AND explanation NOT GLOB '*[A-Za-z-]item [AB]*' AND explanation NOT GLOB '*[A-Za-z-]passage [AB]*'
  AND explanation NOT GLOB '*[A-Za-z-]highlight [AB]*';

-- "The passage A" goes before "passage A", so that no article is left in front. A "B" keeps its
-- number until the last of these steps.
UPDATE links SET explanation =
  replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(explanation,
    'the concept page A', 'the highlight'),
    'The concept page A', 'the highlight'),
    'the concept page B', 'B'),
    'The concept page B', 'B'),
    'the passage A', 'the highlight'),
    'The passage A', 'the highlight'),
    'the passage B', 'B'),
    'The passage B', 'B'),
    'the highlight A', 'the highlight'),
    'The highlight A', 'the highlight'),
    'the highlight B', 'B'),
    'The highlight B', 'B'),
    'the item A', 'the highlight'),
    'The item A', 'the highlight'),
    'the item B', 'B'),
    'The item B', 'B'),
    'the page A', 'the highlight'),
    'The page A', 'the highlight'),
    'the page B', 'B'),
    'The page B', 'B'),
    'the text A', 'the highlight'),
    'The text A', 'the highlight'),
    'the text B', 'B'),
    'The text B', 'B')
WHERE explanation GLOB char(30) || '*';

UPDATE links SET explanation =
  replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(explanation,
    'concept page A', 'the highlight'),
    'Concept page A', 'the highlight'),
    'concept page B', 'B'),
    'Concept page B', 'B'),
    'passage A', 'the highlight'),
    'Passage A', 'the highlight'),
    'passage B', 'B'),
    'Passage B', 'B'),
    'highlight A', 'the highlight'),
    'Highlight A', 'the highlight'),
    'highlight B', 'B'),
    'Highlight B', 'B'),
    'item A', 'the highlight'),
    'Item A', 'the highlight'),
    'item B', 'B'),
    'Item B', 'B'),
    'page A', 'the highlight'),
    'Page A', 'the highlight'),
    'page B', 'B'),
    'Page B', 'B'),
    'text A', 'the highlight'),
    'Text A', 'the highlight'),
    'text B', 'B'),
    'Text B', 'B')
WHERE explanation GLOB char(30) || '*';

UPDATE links SET explanation =
  replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(explanation,
    '(A ', '(the highlight '),
    ' A)', ' the highlight)'),
    ' A ', ' the highlight '),
    ' A''s ', ' the highlight''s '),
    ' A’s ', ' the highlight’s '),
    ' A, ', ' the highlight, '),
    ' A. ', ' the highlight. '),
    ' A; ', ' the highlight; '),
    'B0', 'the other text'),
    'B1', 'the other text'),
    'B2', 'the other text'),
    'B3', 'the other text'),
    'B4', 'the other text'),
    'B5', 'the other text')
WHERE explanation GLOB char(30) || '*';

UPDATE links SET explanation = char(30) || trim(substr(explanation, 2))
WHERE explanation GLOB char(30) || '*';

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
