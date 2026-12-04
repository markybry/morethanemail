-- Lane templates become the user's own to edit (the built-in ones are copied in
-- once), in an order, with one chosen as the lists a new board starts with.
ALTER TABLE "User" ADD COLUMN "templatesSeeded" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "defaultTemplateId" TEXT;
ALTER TABLE "LaneTemplate" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;
