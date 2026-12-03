-- System statuses: Waiting, Blocked and Done, which the app moves cards into by itself.
ALTER TABLE "Lane" ADD COLUMN "role" TEXT;

-- Each workflow's own: the first top-level status of All with that name (or, for
-- Done, the first finished one). Missing ones are added when the board next opens.
UPDATE "Lane" l SET "role" = 'waiting' FROM (
  SELECT DISTINCT ON ("workspaceId") "id" FROM "Lane"
  WHERE "labelId" IS NULL AND "parentId" IS NULL AND lower(trim("name")) = 'waiting'
  ORDER BY "workspaceId", "position"
) w WHERE l."id" = w."id";

UPDATE "Lane" l SET "role" = 'blocked' FROM (
  SELECT DISTINCT ON ("workspaceId") "id" FROM "Lane"
  WHERE "labelId" IS NULL AND "parentId" IS NULL AND lower(trim("name")) IN ('blocked', 'stuck') AND "role" IS NULL
  ORDER BY "workspaceId", "position"
) w WHERE l."id" = w."id";

UPDATE "Lane" l SET "role" = 'done' FROM (
  SELECT DISTINCT ON ("workspaceId") "id" FROM "Lane"
  WHERE "labelId" IS NULL AND "parentId" IS NULL AND "finished" = true AND "role" IS NULL
  ORDER BY "workspaceId", "position"
) w WHERE l."id" = w."id";
