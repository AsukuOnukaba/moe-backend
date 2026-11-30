ALTER TABLE "Product" ADD COLUMN "productType" TEXT;

CREATE INDEX "Product_productType_idx" ON "Product"("productType");
