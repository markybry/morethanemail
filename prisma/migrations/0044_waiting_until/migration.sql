-- The brief can say till when a card waits (an appointment, a deadline): empty to start with.
ALTER TABLE "Email" ADD COLUMN "waitingUntil" TIMESTAMP(3);
