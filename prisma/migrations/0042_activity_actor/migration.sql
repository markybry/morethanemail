-- Which agent made a change through MCP. Until now only Claude was connected
-- (the card already showed these as "Claude: ..."), so earlier ones say so.
ALTER TABLE "Activity" ADD COLUMN "actor" TEXT NOT NULL DEFAULT '';
UPDATE "Activity" SET "actor" = 'Claude' WHERE "kind" = 'mcp';
CREATE INDEX "Activity_emailId_kind_idx" ON "Activity"("emailId", "kind");
