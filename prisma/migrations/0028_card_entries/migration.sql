-- Calendar entries on cards, kept in the app: mail given another day, and the day a card was done.
CREATE TABLE "CardEntry" (
    "id" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'dated',
    "title" TEXT NOT NULL,
    "start" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CardEntry_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CardEntry_emailId_idx" ON "CardEntry"("emailId");
CREATE INDEX "CardEntry_start_idx" ON "CardEntry"("start");

ALTER TABLE "CardEntry" ADD CONSTRAINT "CardEntry_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "Email"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Cards already done: an entry on the day they went into their finished status.
INSERT INTO "CardEntry" ("id", "emailId", "kind", "title", "start")
SELECT 'done_' || p."emailId", p."emailId", 'done', 'Done', p."movedAt"
FROM "Placement" p
JOIN "Lane" l ON l."id" = p."laneId"
WHERE l."finished" = true;
