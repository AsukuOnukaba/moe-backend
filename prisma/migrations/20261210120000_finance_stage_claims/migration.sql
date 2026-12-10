ALTER TABLE "OrderArtisanPayout"
  ADD COLUMN "fundingClaimedById" INTEGER,
  ADD COLUMN "fundingClaimedAt" TIMESTAMP(3),
  ADD COLUMN "transferClaimedById" INTEGER,
  ADD COLUMN "transferClaimedAt" TIMESTAMP(3),
  ADD COLUMN "verificationClaimedById" INTEGER,
  ADD COLUMN "verificationClaimedAt" TIMESTAMP(3);

CREATE INDEX "OrderArtisanPayout_fundingClaimedById_idx" ON "OrderArtisanPayout"("fundingClaimedById");
CREATE INDEX "OrderArtisanPayout_transferClaimedById_idx" ON "OrderArtisanPayout"("transferClaimedById");
CREATE INDEX "OrderArtisanPayout_verificationClaimedById_idx" ON "OrderArtisanPayout"("verificationClaimedById");
