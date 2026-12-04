ALTER TABLE "Product" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ProductRevision" ADD COLUMN "baseVersion" INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX "ProductRevision_pending_product_unique"
  ON "ProductRevision" ("productId") WHERE "status" = 'pending';
