CREATE TABLE "ProductReviewSchedule" (
  "id" SERIAL PRIMARY KEY,
  "productId" INTEGER NOT NULL UNIQUE,
  "lastReviewedAt" TIMESTAMP(3),
  "nextReviewAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'scheduled',
  "lastArtisanConfirmedAt" TIMESTAMP(3),
  "lastRequestIssuedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProductReviewSchedule_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ProductReviewSchedule_nextReviewAt_status_idx" ON "ProductReviewSchedule"("nextReviewAt", "status");
CREATE TABLE "ProductReviewHistory" (
  "id" SERIAL PRIMARY KEY,
  "scheduleId" INTEGER NOT NULL,
  "artisanId" INTEGER NOT NULL,
  "response" JSONB,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "respondedAt" TIMESTAMP(3),
  "status" TEXT NOT NULL DEFAULT 'requested',
  CONSTRAINT "ProductReviewHistory_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ProductReviewSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ProductReviewHistory_scheduleId_requestedAt_idx" ON "ProductReviewHistory"("scheduleId", "requestedAt");
CREATE TABLE "ProductRevision" (
  "id" SERIAL PRIMARY KEY,
  "productId" INTEGER NOT NULL,
  "artisanId" INTEGER NOT NULL,
  "proposedData" JSONB NOT NULL,
  "changedFields" TEXT[] NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedAt" TIMESTAMP(3),
  "reviewerId" INTEGER,
  "rejectionReason" TEXT,
  CONSTRAINT "ProductRevision_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ProductRevision_productId_status_idx" ON "ProductRevision"("productId", "status");
CREATE INDEX "ProductRevision_artisanId_submittedAt_idx" ON "ProductRevision"("artisanId", "submittedAt");
CREATE TABLE "ArtisanMetricVisibility" (
  "metric" TEXT PRIMARY KEY,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
