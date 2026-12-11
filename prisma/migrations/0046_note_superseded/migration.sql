-- A note can be marked out of date: kept, but greyed out. None are, to start with.
ALTER TABLE "Note" ADD COLUMN "superseded" BOOLEAN NOT NULL DEFAULT false;
