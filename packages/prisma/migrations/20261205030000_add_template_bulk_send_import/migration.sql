-- CreateEnum
CREATE TYPE "TemplateBulkSendImportStatus" AS ENUM ('PROCESSING', 'COMPLETED', 'PARTIAL', 'FAILED');

-- CreateEnum
CREATE TYPE "TemplateBulkSendImportRowStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');

-- CreateTable
CREATE TABLE "TemplateBulkSendImport" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "userId" INTEGER NOT NULL,
    "teamId" INTEGER NOT NULL,
    "templateId" INTEGER NOT NULL,
    "sendImmediately" BOOLEAN NOT NULL DEFAULT false,
    "status" "TemplateBulkSendImportStatus" NOT NULL DEFAULT 'PROCESSING',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TemplateBulkSendImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplateBulkSendImportRow" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),
    "importId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "status" "TemplateBulkSendImportRowStatus" NOT NULL DEFAULT 'PENDING',
    "column" TEXT,
    "errorMessage" TEXT,
    "envelopeId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TemplateBulkSendImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TemplateBulkSendImport_teamId_templateId_idx" ON "TemplateBulkSendImport"("teamId", "templateId");

-- CreateIndex
CREATE INDEX "TemplateBulkSendImport_userId_idx" ON "TemplateBulkSendImport"("userId");

-- CreateIndex
CREATE INDEX "TemplateBulkSendImport_status_idx" ON "TemplateBulkSendImport"("status");

-- CreateIndex
CREATE UNIQUE INDEX "TemplateBulkSendImportRow_importId_rowNumber_key" ON "TemplateBulkSendImportRow"("importId", "rowNumber");

-- CreateIndex
CREATE INDEX "TemplateBulkSendImportRow_importId_status_idx" ON "TemplateBulkSendImportRow"("importId", "status");

-- CreateIndex
CREATE INDEX "TemplateBulkSendImportRow_envelopeId_idx" ON "TemplateBulkSendImportRow"("envelopeId");

-- AddForeignKey
ALTER TABLE "TemplateBulkSendImport" ADD CONSTRAINT "TemplateBulkSendImport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateBulkSendImport" ADD CONSTRAINT "TemplateBulkSendImport_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateBulkSendImportRow" ADD CONSTRAINT "TemplateBulkSendImportRow_importId_fkey" FOREIGN KEY ("importId") REFERENCES "TemplateBulkSendImport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateBulkSendImportRow" ADD CONSTRAINT "TemplateBulkSendImportRow_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "Envelope"("id") ON DELETE SET NULL ON UPDATE CASCADE;
