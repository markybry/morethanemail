-- Decisions, things to watch and ticket descriptions are no longer kept apart:
-- each card's go into one note on it. The decisions and watch columns keep
-- their old contents, unused, as the backup of this step.
INSERT INTO "Note" ("id", "emailId", "body", "createdAt")
SELECT
  'brief_' || replace(gen_random_uuid()::text, '-', ''),
  e."id",
  concat_ws(E'\n\n',
    'Moved here from the old sections of this card, 29 December 2026.',
    CASE WHEN e."threadId" LIKE 'local:%' AND e."parentId" IS NULL AND btrim(e."snippet", E' \n\r\t') <> ''
      THEN E'DESCRIPTION\n' || btrim(e."snippet", E' \n\r\t') END,
    CASE WHEN cardinality(e."decisions") > 0
      THEN E'DECIDED\n- ' || array_to_string(e."decisions", E'\n- ') END,
    CASE WHEN cardinality(e."watch") > 0
      THEN E'WATCH\n- ' || array_to_string(e."watch", E'\n- ') END),
  CURRENT_TIMESTAMP
FROM "Email" e
WHERE cardinality(e."decisions") > 0
   OR cardinality(e."watch") > 0
   OR (e."threadId" LIKE 'local:%' AND e."parentId" IS NULL AND btrim(e."snippet", E' \n\r\t') <> '');

-- The description is in the note now. (A ticket linked into another card still
-- shows its text there, so it keeps it.)
UPDATE "Email" SET "snippet" = '' WHERE "threadId" LIKE 'local:%' AND "parentId" IS NULL AND "snippet" <> '';
