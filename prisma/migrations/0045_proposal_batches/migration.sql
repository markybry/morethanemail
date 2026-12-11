-- Changes an agent proposes in one call are grouped, to approve or reject together.
ALTER TABLE "ChangeProposal" ADD COLUMN "batchId" TEXT;
