-- Chasing: when the user last chased whoever a card is waiting on, and when to ask again.
ALTER TABLE "Email" ADD COLUMN "chasedAt" TIMESTAMP(3);
ALTER TABLE "Email" ADD COLUMN "chaseAt" TIMESTAMP(3);
