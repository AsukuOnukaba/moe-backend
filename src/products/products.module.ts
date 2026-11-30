import { Module } from '@nestjs/common';
import { EventsModule } from '../events/events.module';
import { ProductsController } from './products.controller';
import { ProductReviewsService } from './product-reviews.service';
import { ProductSizingService } from '../artisans/product-sizing.service';
import { ProductsService } from './products.service';
import { ProductAvailabilityReviewService } from './product-availability-review.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [EventsModule, NotificationsModule],
  controllers: [ProductsController],
  providers: [ProductsService, ProductReviewsService, ProductSizingService, ProductAvailabilityReviewService],
  exports: [ProductsService, ProductAvailabilityReviewService],
})
export class ProductsModule {}
