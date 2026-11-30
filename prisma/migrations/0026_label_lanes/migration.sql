-- AlterTable
ALTER TABLE "Lane" ADD COLUMN     "labelId" TEXT,
ADD COLUMN     "parentId" TEXT;

-- CreateTable
CREATE TABLE "LaneCustom" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "labelId" TEXT NOT NULL,
    "names" JSONB NOT NULL DEFAULT '{}',
    "hidden" JSONB NOT NULL DEFAULT '{}',
    "laneOrder" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "LaneCustom_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LaneCustom_workspaceId_labelId_key" ON "LaneCustom"("workspaceId", "labelId");

-- CreateIndex
CREATE INDEX "Lane_parentId_idx" ON "Lane"("parentId");

-- AddForeignKey
ALTER TABLE "Lane" ADD CONSTRAINT "Lane_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Lane"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LaneCustom" ADD CONSTRAINT "LaneCustom_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

