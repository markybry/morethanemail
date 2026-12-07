-- What Gmail last said about each thread (headers, dates, labels), so an
-- unchanged thread isn't looked up in Gmail again by a fresh server instance.
CREATE TABLE "ThreadMeta" (
    "userId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "historyId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ThreadMeta_pkey" PRIMARY KEY ("userId","threadId")
);

ALTER TABLE "ThreadMeta" ADD CONSTRAINT "ThreadMeta_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
