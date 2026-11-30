import { Module } from '@nestjs/common';
import { KeywordsModule } from '../keywords/keywords.module';
import { ArtisanReviewsService } from './artisan-reviews.service';
import { ArtisanVerificationService } from './artisan-verification.service';
import { ArtisansController } from './artisans.controller';
import { ArtisansService } from './artisans.service';
import { ProductVariationsService } from './product-variations.service';
import { ProductSizingService } from './product-sizing.service';
import { ProductsModule } from '../products/products.module';

@Module({
  imports: [KeywordsModule, ProductsModule],
  controllers: [ArtisansController],
  providers: [ArtisansService, ArtisanReviewsService, ArtisanVerificationService, ProductVariationsService, ProductSizingService],
  exports: [ArtisanReviewsService, ArtisanVerificationService, ProductVariationsService, ProductSizingService],
})
export class ArtisansModule {}
