-- Who does each task: free text ("me", a person, an outside party, "agent").
-- Empty for every existing task: suggestions from titles are offered, never applied.
ALTER TABLE "Task" ADD COLUMN "owner" TEXT NOT NULL DEFAULT '';
