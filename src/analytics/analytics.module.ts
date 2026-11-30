import { Module } from '@nestjs/common';
import { PerformanceAnalyticsService } from './performance-analytics.service';

@Module({ providers: [PerformanceAnalyticsService], exports: [PerformanceAnalyticsService] })
export class AnalyticsModule {}
