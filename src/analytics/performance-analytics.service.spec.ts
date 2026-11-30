import { ForbiddenException } from '@nestjs/common';
import { PerformanceAnalyticsService } from './performance-analytics.service';

describe('PerformanceAnalyticsService contracts', () => {
  it('rejects non-artisan access to artisan product metrics', async () => {
    const service = new PerformanceAnalyticsService({} as any);
    await expect(service.artisanProducts({ sub: 1, role: 'customer' } as any, {})).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('omits disabled metrics without inventing values', () => {
    const service = new PerformanceAnalyticsService({} as any) as any;
    expect(service.omitMetrics({ id: 2, name: 'Test', revenue: 0, disputes: null, views: null, availability: null }, ['views'])).toEqual({ id: 2, name: 'Test', views: null, availability: null });
  });
});
