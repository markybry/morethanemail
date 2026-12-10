-- A card tracked from the Inbox and not opened or moved since: marked New.
ALTER TABLE "Placement" ADD COLUMN "fresh" BOOLEAN NOT NULL DEFAULT false;
