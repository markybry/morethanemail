-- Related cards: two cards that bear on each other without being merged.
CREATE TABLE "CardRelation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "aId" TEXT NOT NULL,
    "bId" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CardRelation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CardRelation_aId_bId_key" ON "CardRelation"("aId", "bId");
CREATE INDEX "CardRelation_bId_idx" ON "CardRelation"("bId");

ALTER TABLE "CardRelation" ADD CONSTRAINT "CardRelation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CardRelation" ADD CONSTRAINT "CardRelation_aId_fkey" FOREIGN KEY ("aId") REFERENCES "Email"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CardRelation" ADD CONSTRAINT "CardRelation_bId_fkey" FOREIGN KEY ("bId") REFERENCES "Email"("id") ON DELETE CASCADE ON UPDATE CASCADE;
