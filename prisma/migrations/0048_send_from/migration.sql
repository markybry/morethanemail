-- The address to send from, per label: { labelId: address }.
ALTER TABLE "User" ADD COLUMN "sendFrom" JSONB NOT NULL DEFAULT '{}';
