-- The day the user starts using the app from: older mail stays out of triage.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "startDate" TIMESTAMP(3);
