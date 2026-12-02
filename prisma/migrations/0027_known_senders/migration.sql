-- Senders (domains, or whole addresses for webmail) learned from mail the user
-- put in a status, filed or labelled; and ones they told it to forget.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "knownSenders" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "forgottenSenders" TEXT[] DEFAULT ARRAY[]::TEXT[];
