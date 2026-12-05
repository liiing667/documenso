-- CreateEnum
CREATE TYPE "SigningReminderBatchTrigger" AS ENUM ('SWEEP', 'MANUAL', 'RETRY');

-- CreateEnum
CREATE TYPE "SigningReminderRecordStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "SigningReminderBatch" (
    "id" TEXT NOT NULL,
    "trigger" "SigningReminderBatchTrigger" NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "envelopeId" TEXT NOT NULL,
    "teamId" INTEGER,
    "actorUserId" INTEGER,
    "total" INTEGER NOT NULL DEFAULT 0,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "SigningReminderBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SigningReminderRecord" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "recipientId" INTEGER NOT NULL,
    "status" "SigningReminderRecordStatus" NOT NULL DEFAULT 'QUEUED',
    "scheduledFor" TIMESTAMP(3),
    "expiresAtSnapshot" TIMESTAMP(3),
    "signingOrderSnapshot" INTEGER,
    "recipientEmail" VARCHAR(255) NOT NULL,
    "recipientName" VARCHAR(255) NOT NULL DEFAULT '',
    "recipientRole" "RecipientRole" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "skipReason" VARCHAR(128),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SigningReminderRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SigningReminderBatch_envelopeId_createdAt_idx" ON "SigningReminderBatch"("envelopeId", "createdAt");

-- CreateIndex
CREATE INDEX "SigningReminderBatch_trigger_idx" ON "SigningReminderBatch"("trigger");

-- CreateIndex
CREATE UNIQUE INDEX "SigningReminderRecord_batchId_recipientId_key" ON "SigningReminderRecord"("batchId", "recipientId");

-- CreateIndex
CREATE INDEX "SigningReminderRecord_batchId_idx" ON "SigningReminderRecord"("batchId");

-- CreateIndex
CREATE INDEX "SigningReminderRecord_envelopeId_createdAt_idx" ON "SigningReminderRecord"("envelopeId", "createdAt");

-- CreateIndex
CREATE INDEX "SigningReminderRecord_recipientId_idx" ON "SigningReminderRecord"("recipientId");

-- CreateIndex
CREATE INDEX "SigningReminderRecord_status_idx" ON "SigningReminderRecord"("status");

-- AddForeignKey
ALTER TABLE "SigningReminderBatch" ADD CONSTRAINT "SigningReminderBatch_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "Envelope"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningReminderRecord" ADD CONSTRAINT "SigningReminderRecord_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "SigningReminderBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningReminderRecord" ADD CONSTRAINT "SigningReminderRecord_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "Envelope"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningReminderRecord" ADD CONSTRAINT "SigningReminderRecord_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "Recipient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
