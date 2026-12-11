-- The card brief: what's going on, at the top of the card. "Where it's at" is
-- the existing summary column; these are the rest. All empty to start with.
ALTER TABLE "Email" ADD COLUMN "waitingOn" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Email" ADD COLUMN "waitingSince" TIMESTAMP(3);
ALTER TABLE "Email" ADD COLUMN "decisions" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Email" ADD COLUMN "watch" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Email" ADD COLUMN "files" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Email" ADD COLUMN "briefUpdatedAt" TIMESTAMP(3);
ALTER TABLE "Email" ADD COLUMN "briefUpdatedBy" TEXT NOT NULL DEFAULT '';
