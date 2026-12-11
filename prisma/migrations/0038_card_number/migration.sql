-- Each card gets a number (#42) to refer to it by, as its title can change.
-- One sequence per user. Existing cards (on the board now or before, and
-- tickets) are numbered oldest first; new ones get the next as they arrive.
ALTER TABLE "Email" ADD COLUMN "number" INTEGER;

UPDATE "Email" e
SET "number" = n.num
FROM (
  SELECT x."id", ROW_NUMBER() OVER (PARTITION BY x."userId" ORDER BY x."createdAt", x."id") AS num
  FROM "Email" x
  WHERE x."parentId" IS NULL
    AND (x."threadId" LIKE 'local:%' OR EXISTS (SELECT 1 FROM "Placement" p WHERE p."emailId" = x."id"))
) n
WHERE e."id" = n."id";

CREATE UNIQUE INDEX "Email_userId_number_key" ON "Email"("userId", "number");
