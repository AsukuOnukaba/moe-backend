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

  it('uses Prisma orderBy arrays for admin and artisan product performance', async () => {
    const productFindMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      product: { findMany: productFindMany, count: jest.fn().mockResolvedValue(0) },
      artisanMetricVisibility: { findMany: jest.fn().mockResolvedValue([]) },
    } as any;
    const service = new PerformanceAnalyticsService(prisma);

    await service.adminProducts({ page: 1, pageSize: 20, dir: 'desc' });
    await service.artisanProducts({ sub: 37, role: 'artisan' } as any, { page: 1, pageSize: 20, dir: 'asc' });

    expect(productFindMany).toHaveBeenCalledTimes(2);
    expect(productFindMany.mock.calls[0][0].orderBy).toEqual([{ updatedAt: 'desc' }, { id: 'asc' }]);
    expect(productFindMany.mock.calls[1][0].orderBy).toEqual([{ updatedAt: 'asc' }, { id: 'asc' }]);
    expect(Array.isArray(productFindMany.mock.calls[0][0].orderBy)).toBe(true);
  });

  it('searches product and associated artisan fields server-side', async () => {
    const productFindMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      product: { findMany: productFindMany, count: jest.fn().mockResolvedValue(0) },
    } as any;
    const service = new PerformanceAnalyticsService(prisma);

    await service.adminProducts({ q: 'Leather Lab', page: 1, pageSize: 20 });

    const where = productFindMany.mock.calls[0][0].where;
    expect(where.OR).toEqual(expect.arrayContaining([
      { name: { contains: 'Leather Lab', mode: 'insensitive' } },
      { description: { contains: 'Leather Lab', mode: 'insensitive' } },
      { provider: { name: { contains: 'Leather Lab', mode: 'insensitive' } } },
      { provider: { artisanProfile: { is: { brandName: { contains: 'Leather Lab', mode: 'insensitive' } } } } },
      { provider: { artisanProfile: { is: { businessName: { contains: 'Leather Lab', mode: 'insensitive' } } } } },
    ]));
  });
});
