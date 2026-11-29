ALTER TABLE "ArtisanVerificationDocument"
  ADD COLUMN "documentName" TEXT,
  ADD COLUMN "documentKey" TEXT;

CREATE INDEX "ArtisanVerificationDocument_artisanId_documentKey_idx"
  ON "ArtisanVerificationDocument"("artisanId", "documentKey");
