-- CreateEnum
CREATE TYPE "TemplateBulkSendImportStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED');

-- CreateEnum
CREATE TYPE "TemplateBulkSendImportRowStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCESS', 'FAILED');

-- CreateTable
CREATE TABLE "TemplateBulkSendImport" (
    "id" TEXT NOT NULL,
    "status" "TemplateBulkSendImportStatus" NOT NULL DEFAULT 'PENDING',
    "sendImmediately" BOOLEAN NOT NULL DEFAULT false,
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "templateId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "teamId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TemplateBulkSendImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplateBulkSendImportRow" (
    "id" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "status" "TemplateBulkSendImportRowStatus" NOT NULL DEFAULT 'PENDING',
    "rowData" JSONB NOT NULL,
    "errors" JSONB NOT NULL,
    "errorMessage" TEXT,
    "envelopeId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "importId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TemplateBulkSendImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TemplateBulkSendImport_teamId_idx" ON "TemplateBulkSendImport"("teamId");

-- CreateIndex
CREATE INDEX "TemplateBulkSendImport_templateId_idx" ON "TemplateBulkSendImport"("templateId");

-- CreateIndex
CREATE INDEX "TemplateBulkSendImport_userId_idx" ON "TemplateBulkSendImport"("userId");

-- CreateIndex
CREATE INDEX "TemplateBulkSendImportRow_importId_status_idx" ON "TemplateBulkSendImportRow"("importId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TemplateBulkSendImportRow_importId_rowNumber_key" ON "TemplateBulkSendImportRow"("importId", "rowNumber");

-- AddForeignKey
ALTER TABLE "TemplateBulkSendImportRow" ADD CONSTRAINT "TemplateBulkSendImportRow_importId_fkey" FOREIGN KEY ("importId") REFERENCES "TemplateBulkSendImport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
