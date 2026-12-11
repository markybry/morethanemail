-- Agents can propose changes instead of making them; the user approves or
-- rejects each. Per kind of change, whether agents must propose: empty means
-- the defaults (moving, merging, archiving and relabelling need approval).
ALTER TABLE "User" ADD COLUMN "agentRules" JSONB NOT NULL DEFAULT '{}';

CREATE TABLE "ChangeProposal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "change" JSONB NOT NULL,
    "summary" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "result" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "ChangeProposal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ChangeProposal_userId_status_idx" ON "ChangeProposal"("userId", "status");
CREATE INDEX "ChangeProposal_emailId_idx" ON "ChangeProposal"("emailId");

ALTER TABLE "ChangeProposal" ADD CONSTRAINT "ChangeProposal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChangeProposal" ADD CONSTRAINT "ChangeProposal_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "Email"("id") ON DELETE CASCADE ON UPDATE CASCADE;
