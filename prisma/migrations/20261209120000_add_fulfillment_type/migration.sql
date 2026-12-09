ALTER TABLE "Product" ADD COLUMN "fulfillmentType" TEXT;
ALTER TABLE "Order" ADD COLUMN "fulfillmentType" TEXT;

CREATE INDEX "Product_fulfillmentType_idx" ON "Product"("fulfillmentType");
CREATE INDEX "Order_fulfillmentType_idx" ON "Order"("fulfillmentType");
