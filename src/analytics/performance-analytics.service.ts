import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import type { AccessTokenPayload } from '../auth/types/jwt-payload';
import { activeProductWhere } from '../common/active-product';

export type PerformanceQuery = {
  from?: string; to?: string; q?: string; sort?: string; dir?: 'asc' | 'desc';
  page?: number; pageSize?: number; category?: string; artisanId?: number; status?: string;
};

const completed = new Set(['completed', 'delivered', 'customer_accepted']);
const cancelled = new Set(['cancelled', 'rejected']);

function range(q: PerformanceQuery) {
  const from = q.from ? new Date(`${q.from}T00:00:00.000Z`) : undefined;
  const to = q.to ? new Date(`${q.to}T23:59:59.999Z`) : undefined;
  return from || to ? { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } : undefined;
}

@Injectable()
export class PerformanceAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  private async productMetrics(ids: number[], q: PerformanceQuery) {
    if (!ids.length) return new Map<number, any>();
    const createdAt = range(q);
    const orders = await this.prisma.order.findMany({ where: { productId: { in: ids }, isTestOrder: false, ...(createdAt ? { createdAt } : {}) }, select: { id: true, productId: true, status: true, price: true, currency: true, createdAt: true } });
    const orderIds = orders.map((o) => o.id);
    const [events, reviews, disputes] = await Promise.all([
      this.prisma.userBehaviourEvent.findMany({ where: { eventType: 'product_view', entityType: 'product', entityId: { in: ids.map(String) }, ...(createdAt ? { createdAt } : {}) }, select: { entityId: true, sessionId: true } }),
      this.prisma.productReview.groupBy({ by: ['productId'], where: { productId: { in: ids }, status: 'approved' }, _avg: { rating: true }, _count: { _all: true } }),
      orderIds.length ? this.prisma.dispute.groupBy({ by: ['orderId'], where: { orderId: { in: orderIds } }, _count: { _all: true } }) : [],
    ]);
    const disputeOrders = new Set(disputes.map((d) => d.orderId));
    const by = new Map<number, any>();
    for (const id of ids) by.set(id, { views: null, uniqueViews: null, orders: 0, completedOrders: 0, cancelledOrders: 0, disputes: 0, averageRating: null, reviewCount: null, lastOrderAt: null, conversionRate: null, revenue: null, revenueByCurrency: {} });
    const sessions = new Map<number, Set<string>>();
    for (const e of events) { const productId = Number(e.entityId); const m = by.get(productId); if (!m) continue; m.views = (m.views ?? 0) + 1; const set = sessions.get(productId) ?? new Set<string>(); set.add(e.sessionId); sessions.set(productId, set); }
    for (const [productId, set] of sessions) by.get(productId).uniqueViews = set.size;
    for (const r of reviews) { const m = by.get(r.productId); if (m) { m.averageRating = r._avg.rating ?? null; m.reviewCount = r._count._all; } }
    for (const o of orders) { const m = by.get(o.productId); if (!m) continue; m.orders++; if (completed.has(o.status)) m.completedOrders++; if (cancelled.has(o.status)) m.cancelledOrders++; if (disputeOrders.has(o.id)) m.disputes++; if (!m.lastOrderAt || o.createdAt > m.lastOrderAt) m.lastOrderAt = o.createdAt; if (completed.has(o.status) && o.price != null) m.revenueByCurrency[o.currency] = (m.revenueByCurrency[o.currency] ?? 0) + o.price; }
    for (const m of by.values()) { m.conversionRate = m.views && m.views > 0 ? m.orders / m.views : null; if (Object.keys(m.revenueByCurrency).length === 1) m.revenue = Object.values(m.revenueByCurrency)[0]; }
    return by;
  }

  async adminProducts(q: PerformanceQuery) {
    const page = Math.max(1, Number(q.page ?? 1)); const pageSize = Math.min(100, Math.max(1, Number(q.pageSize ?? 20)));
    // Admin performance includes pending/rejected products for operational
    // reporting, but never soft-deleted products.
    const where: any = { ...activeProductWhere, ...(q.artisanId ? { providerId: q.artisanId } : {}), ...(q.category ? { category: q.category } : {}), ...(q.status ? { status: q.status } : {}) };
    if (q.q?.trim()) where.OR = [{ name: { contains: q.q.trim(), mode: 'insensitive' } }, { description: { contains: q.q.trim(), mode: 'insensitive' } }];
    const [rows, total] = await Promise.all([this.prisma.product.findMany({ where, orderBy: { updatedAt: q.dir === 'asc' ? 'asc' : 'desc' }, skip: (page - 1) * pageSize, take: pageSize, select: { id: true, name: true, category: true, status: true, createdAt: true, updatedAt: true, providerId: true, stockCount: true, reviewSchedule: true, imageUrl: true, provider: { select: { name: true } } } }), this.prisma.product.count({ where })]);
    const metrics = await this.productMetrics(rows.map((r) => r.id), q);
    const data = rows.map((r) => ({ ...r, artisanName: r.provider?.name ?? null, provider: undefined, lastReviewAt: r.reviewSchedule?.lastReviewedAt ?? null, nextReviewAt: r.reviewSchedule?.nextReviewAt ?? null, availability: r.stockCount == null ? null : r.stockCount > 0 ? 'available' : 'out_of_stock', ...metrics.get(r.id) }));
    return { summary: { productCount: total }, trend: [], data, pagination: { page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)), totalItems: total } };
  }

  async adminProduct(id: number, q: PerformanceQuery) { const product = await this.prisma.product.findFirst({ where: { id, ...activeProductWhere }, select: { id: true, name: true, category: true, status: true, createdAt: true, updatedAt: true, stockCount: true, imageUrl: true, reviewSchedule: true, providerId: true, provider: { select: { name: true } } } }); if (!product) throw new NotFoundException('Product not found'); const metrics = await this.productMetrics([id], q); return { metrics: { ...product, artisanName: product.provider?.name ?? null, provider: undefined, ...metrics.get(id) }, trend: [] }; }

  private async visibleForArtisans() { const rows = await this.prisma.artisanMetricVisibility.findMany(); return rows.filter((r) => r.enabled).map((r) => r.metric); }
  async artisanProducts(user: AccessTokenPayload, q: PerformanceQuery) {
    if (user.role !== 'artisan') throw new ForbiddenException('Forbidden');
    const result = await this.adminProducts({ ...q, artisanId: user.sub }); const visible = await this.visibleForArtisans();
    return { ...result, visibleMetrics: visible, data: result.data.map((row: any) => this.omitMetrics(row, visible)) };
  }
  async artisanProduct(user: AccessTokenPayload, id: number, q: PerformanceQuery) {
    if (user.role !== 'artisan') throw new ForbiddenException('Forbidden');
    const product = await this.prisma.product.findFirst({ where: { id, providerId: user.sub } }); if (!product) throw new NotFoundException('Product not found');
    const result = await this.adminProduct(id, q); const visible = await this.visibleForArtisans(); return { ...result, visibleMetrics: visible, metrics: this.omitMetrics(result.metrics as any, visible) };
  }
  private omitMetrics(row: any, visible: string[]) { const keep = new Set(['id', 'name', 'category', 'status', 'createdAt', 'updatedAt', 'availability', 'lastReviewAt', 'nextReviewAt']); const out: any = {}; for (const [key, value] of Object.entries(row)) if (keep.has(key) || visible.includes(key)) out[key] = value; return out; }

  async adminArtisans(q: PerformanceQuery) {
    const page = Math.max(1, Number(q.page ?? 1)); const pageSize = Math.min(100, Math.max(1, Number(q.pageSize ?? 20)));
    const where: any = { status: { not: 'deleted' }, ...(q.artisanId ? { userId: q.artisanId } : {}) }; const [rows, total] = await Promise.all([this.prisma.artisanProfile.findMany({ where, orderBy: { createdAt: q.dir === 'asc' ? 'asc' : 'desc' }, skip: (page - 1) * pageSize, take: pageSize, select: { userId: true, createdAt: true, status: true, rating: true, reviewCount: true } }), this.prisma.artisanProfile.count({ where })]);
    const data = await Promise.all(rows.map(async (a) => { const products = await this.prisma.product.findMany({ where: { providerId: a.userId }, select: { id: true, status: true } }); const m = await this.productMetrics(products.map((p) => p.id), q); const values = [...m.values()]; return { id: a.userId, onboardedAt: a.createdAt, status: a.status, totalProducts: products.length, approvedProducts: products.filter((p) => p.status === 'approved').length, profileViews: null, uniqueProfileViews: null, orders: values.reduce((n, x) => n + x.orders, 0), completedOrders: values.reduce((n, x) => n + x.completedOrders, 0), reviewCount: a.reviewCount ?? null, averageRating: a.rating ?? null, disputes: values.reduce((n, x) => n + x.disputes, 0), lastProfileInteractionAt: null, lastProductUpdateAt: null, lastLoginAt: null }; }));
    return { summary: { artisanCount: total }, trend: [], data, pagination: { page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)), totalItems: total } };
  }
  async adminArtisan(id: number, q: PerformanceQuery) { const result = await this.adminArtisans({ ...q, page: 1, pageSize: 1, artisanId: id }); if (!result.data[0]) throw new NotFoundException('Artisan not found'); return { metrics: result.data[0], trend: [] }; }
}
