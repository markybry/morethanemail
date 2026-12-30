-- One row per draft sent (or being sent) from a card, so it can't go twice. No email content.
CREATE TABLE "DraftSend" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'sending',
    "messageId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DraftSend_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DraftSend_userId_draftId_key" ON "DraftSend"("userId", "draftId");
ALTER TABLE "DraftSend" ADD CONSTRAINT "DraftSend_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Threads with an unsent draft were kept as if the draft were their latest email: ask Gmail about them again.
UPDATE "Email" SET "historyId" = NULL WHERE 'DRAFT' = ANY("labelIds");
