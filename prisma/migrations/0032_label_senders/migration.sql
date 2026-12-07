-- Who each label's mail is from, so a label's first list can search the Inbox
-- for mail from them directly (rather than filtering the newest page of it).
CREATE TABLE "LabelSender" (
    "userId" TEXT NOT NULL,
    "labelId" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LabelSender_pkey" PRIMARY KEY ("userId","labelId","sender")
);

ALTER TABLE "LabelSender" ADD CONSTRAINT "LabelSender_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
