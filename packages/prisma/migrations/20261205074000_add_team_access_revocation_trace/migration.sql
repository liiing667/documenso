-- CreateTable
CREATE TABLE "TeamAccessRevocationTrace" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "teamId" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "actorUserId" INTEGER,
    "targetUserIds" INTEGER[],
    "trace" JSONB NOT NULL,

    CONSTRAINT "TeamAccessRevocationTrace_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TeamAccessRevocationTrace_teamId_idx" ON "TeamAccessRevocationTrace"("teamId");

-- CreateIndex
CREATE INDEX "TeamAccessRevocationTrace_createdAt_idx" ON "TeamAccessRevocationTrace"("createdAt");

-- CreateIndex
CREATE INDEX "TeamAccessRevocationTrace_reason_idx" ON "TeamAccessRevocationTrace"("reason");

-- AddForeignKey
ALTER TABLE "TeamAccessRevocationTrace" ADD CONSTRAINT "TeamAccessRevocationTrace_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
