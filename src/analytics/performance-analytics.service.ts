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

function day(value: Date) { return value.toISOString().slice(0, 10); }

@Injectable()
export class PerformanceAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  private async productMetrics(ids: number[], q: PerformanceQuery) {
    if (!ids.length) return new Map<number, any>();
    const createdAt = range(q);
    const [orders, events, reviews] = await Promise.all([
      this.prisma.order.findMany({ where: { productId: { in: ids }, isTestOrder: false, ...(createdAt ? { createdAt } : {}) }, select: { id: true, productId: true, status: true, price: true, currency: true, createdAt: true } }),
      this.prisma.userBehaviourEvent.findMany({ where: { eventType: 'product_view', entityType: 'product', entityId: { in: ids.map(String) }, ...(createdAt ? { createdAt } : {}) }, select: { entityId: true, sessionId: true, createdAt: true } }),
      this.prisma.productReview.groupBy({ by: ['productId'], where: { productId: { in: ids }, status: 'approved' }, _avg: { rating: true }, _count: { _all: true } }),
    ]);
    const by = new Map<number, any>();
    for (const id of ids) by.set(id, { views: null, uniqueViews: null, orders: 0, completedOrders: 0, cancelledOrders: 0, disputes: 0, averageRating: null, reviewCount: null, lastOrderAt: null, conversionRate: null, revenue: null, revenueByCurrency: {} });
    const sessions = new Map<number, Set<string>>();
    for (const e of events) { const id = Number(e.entityId); const m = by.get(id); if (!m) continue; m.views = (m.views ?? 0) + 1; const set = sessions.get(id) ?? new Set<string>(); set.add(e.sessionId); sessions.set(id, set); }
    for (const [id, set] of sessions) by.get(id).uniqueViews = set.size;
    for (const r of reviews) { const m = by.get(r.productId); if (m) { m.averageRating = r._avg.rating ?? null; m.reviewCount = r._count._all; } }
    if (orders.length) {
      const disputes = await this.prisma.dispute.groupBy({ by: ['orderId'], where: { orderId: { in: orders.map(o => o.id) } }, _count: { _all: true } });
      const disputed = new Set(disputes.map(d => d.orderId));
      for (const o of orders) { const m = by.get(o.productId); if (!m) continue; m.orders++; if (completed.has(o.status)) m.completedOrders++; if (cancelled.has(o.status)) m.cancelledOrders++; if (disputed.has(o.id)) m.disputes++; if (!m.lastOrderAt || o.createdAt > m.lastOrderAt) m.lastOrderAt = o.createdAt; if (completed.has(o.status) && o.price != null) m.revenueByCurrency[o.currency] = (m.revenueByCurrency[o.currency] ?? 0) + o.price; }
    }
    for (const m of by.values()) { m.conversionRate = m.views && m.views > 0 ? m.orders / m.views : null; const currencies = Object.keys(m.revenueByCurrency); if (currencies.length === 1) m.revenue = m.revenueByCurrency[currencies[0]]; }
    return by;
  }

  private async productTrend(ids: number[], q: PerformanceQuery) {
    if (!ids.length) return [];
    const createdAt = range(q); const [events, orders] = await Promise.all([
      this.prisma.userBehaviourEvent.findMany({ where: { eventType: 'product_view', entityType: 'product', entityId: { in: ids.map(String) }, ...(createdAt ? { createdAt } : {}) }, select: { createdAt: true } }),
      this.prisma.order.findMany({ where: { productId: { in: ids }, isTestOrder: false, ...(createdAt ? { createdAt } : {}) }, select: { createdAt: true, status: true, price: true, currency: true } }),
    ]);
    const buckets = new Map<string, any>(); const ensure = (d: Date) => { const key = day(d); const row = buckets.get(key) ?? { date: key, views: 0, orders: 0, completedOrders: 0, revenueByCurrency: {} }; buckets.set(key, row); return row; };
    for (const e of events) ensure(e.createdAt).views++;
    for (const o of orders) { const row = ensure(o.createdAt); row.orders++; if (completed.has(o.status)) { row.completedOrders++; if (o.price != null) row.revenueByCurrency[o.currency] = (row.revenueByCurrency[o.currency] ?? 0) + o.price; } }
    if (q.from && q.to) { for (let cursor = new Date(`${q.from}T00:00:00.000Z`); cursor <= new Date(`${q.to}T00:00:00.000Z`); cursor.setUTCDate(cursor.getUTCDate() + 1)) ensure(cursor); }
    return [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date)).map(row => { const currencies = Object.keys(row.revenueByCurrency); return { ...row, revenue: currencies.length === 1 ? row.revenueByCurrency[currencies[0]] : null }; });
  }

  private productWhere(q: PerformanceQuery) {
    const where: any = { ...activeProductWhere, ...(q.artisanId ? { providerId: q.artisanId } : {}), ...(q.category ? { category: q.category } : {}), ...(q.status ? { status: q.status } : {}) };
    if (q.q?.trim()) {
      const term = { contains: q.q.trim(), mode: 'insensitive' };
      // Product Performance is a product report: artisan matches must return
      // that artisan's products, rather than a separate artisan result set.
      where.OR = [
        { name: term },
        { description: term },
        { provider: { name: term } },
        { provider: { artisanProfile: { is: { brandName: term } } } },
        { provider: { artisanProfile: { is: { businessName: term } } } },
        { artisan: { is: { brandName: term } } },
        { artisan: { is: { businessName: term } } },
      ];
    }
    return where;
  }

  private async productSummary(rows: any[], q: PerformanceQuery) {
    const ids = rows.map(r => r.id); const metrics = await this.productMetrics(ids, q); const values = [...metrics.values()];
    const summary: any = { totalProducts: rows.length, approvedProducts: rows.filter(r => r.status === 'approved').length, pendingApproval: rows.filter(r => r.status === 'pending').length, dueForReview: rows.filter(r => r.reviewSchedule && new Date(r.reviewSchedule.nextReviewAt) <= new Date()).length };
    for (const key of ['orders', 'completedOrders', 'cancelledOrders', 'disputes']) summary[key] = values.reduce((n, m) => n + (typeof m[key] === 'number' ? m[key] : 0), 0);
    for (const key of ['views', 'uniqueViews']) summary[key] = values.some(m => typeof m[key] === 'number') ? values.reduce((n, m) => n + (typeof m[key] === 'number' ? m[key] : 0), 0) : null;
    const rated = values.filter(m => typeof m.averageRating === 'number'); summary.averageRating = rated.length ? rated.reduce((n, m) => n + m.averageRating, 0) / rated.length : null; summary.reviewCount = values.reduce((n, m) => n + (m.reviewCount ?? 0), 0); const views = values.reduce((n, m) => n + (m.views ?? 0), 0); summary.conversionRate = views ? summary.orders / views : null;
    summary.revenueByCurrency = {}; for (const m of values) for (const [currency, amount] of Object.entries(m.revenueByCurrency)) summary.revenueByCurrency[currency] = (summary.revenueByCurrency[currency] ?? 0) + Number(amount); const currencies = Object.keys(summary.revenueByCurrency); summary.revenue = currencies.length === 1 ? summary.revenueByCurrency[currencies[0]] : null;
    return { summary, metrics };
  }

  async adminProducts(q: PerformanceQuery) {
    const page = Math.max(1, Number(q.page ?? 1)); const pageSize = Math.min(100, Math.max(1, Number(q.pageSize ?? 20))); const where = this.productWhere(q);
    const select = { id: true, name: true, category: true, status: true, createdAt: true, updatedAt: true, providerId: true, stockCount: true, reviewSchedule: true, imageUrl: true, provider: { select: { name: true } } } as const;
    const [allRows, total] = await Promise.all([this.prisma.product.findMany({ where, orderBy: [{ updatedAt: q.dir === 'asc' ? 'asc' : 'desc' }, { id: 'asc' }], select }), this.prisma.product.count({ where })]);
    const { summary, metrics } = await this.productSummary(allRows, q); summary.totalProducts = total; const allData = allRows.map(r => ({ ...r, artisanName: r.provider?.name ?? null, provider: undefined, lastReviewAt: r.reviewSchedule?.lastReviewedAt ?? null, nextReviewAt: r.reviewSchedule?.nextReviewAt ?? null, availability: r.stockCount == null ? null : r.stockCount > 0 ? 'available' : 'out_of_stock', ...metrics.get(r.id) }));
    if (q.sort) { const direction = q.dir === 'asc' ? 1 : -1; allData.sort((a: any, b: any) => { const av = a[q.sort!]; const bv = b[q.sort!]; if (av == null && bv == null) return 0; if (av == null) return 1; if (bv == null) return -1; return (av < bv ? -1 : av > bv ? 1 : 0) * direction; }); }
    const data = allData.slice((page - 1) * pageSize, page * pageSize);
    return { summary, trend: await this.productTrend(allRows.map(r => r.id), q), data, pagination: { page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)), totalItems: total } };
  }

  async adminProduct(id: number, q: PerformanceQuery) { const product = await this.prisma.product.findFirst({ where: { id, ...activeProductWhere }, select: { id: true, name: true, category: true, status: true, createdAt: true, updatedAt: true, stockCount: true, imageUrl: true, reviewSchedule: true, providerId: true, provider: { select: { name: true } } } }); if (!product) throw new NotFoundException('Product not found'); const metrics = await this.productMetrics([id], q); return { metrics: { ...product, artisanName: product.provider?.name ?? null, provider: undefined, ...metrics.get(id) }, trend: await this.productTrend([id], q) }; }

  private async visibleForArtisans() { const rows = await this.prisma.artisanMetricVisibility.findMany(); return rows.filter(r => r.enabled).map(r => r.metric); }
  async artisanProducts(user: AccessTokenPayload, q: PerformanceQuery) { if (user.role !== 'artisan') throw new ForbiddenException('Forbidden'); const result = await this.adminProducts({ ...q, artisanId: user.sub }); const visible = await this.visibleForArtisans(); return { ...result, visibleMetrics: visible, data: result.data.map(row => this.omitMetrics(row, visible)) }; }
  async artisanProduct(user: AccessTokenPayload, id: number, q: PerformanceQuery) { if (user.role !== 'artisan') throw new ForbiddenException('Forbidden'); const product = await this.prisma.product.findFirst({ where: { id, providerId: user.sub } }); if (!product) throw new NotFoundException('Product not found'); const result = await this.adminProduct(id, q); const visible = await this.visibleForArtisans(); return { ...result, visibleMetrics: visible, metrics: this.omitMetrics(result.metrics, visible) }; }
  private omitMetrics(row: any, visible: string[]) { const keep = new Set(['id', 'name', 'category', 'status', 'createdAt', 'updatedAt', 'availability', 'lastReviewAt', 'nextReviewAt', 'artisanName', 'providerId', 'stockCount', 'imageUrl', 'reviewSchedule']); const out: any = {}; for (const [key, value] of Object.entries(row)) if (keep.has(key) || visible.includes(key)) out[key] = value; return out; }

  async adminArtisans(q: PerformanceQuery) {
    const page = Math.max(1, Number(q.page ?? 1)); const pageSize = Math.min(100, Math.max(1, Number(q.pageSize ?? 20))); const from = range(q); const profileWhere: any = { status: { not: 'deleted' } }; if (q.artisanId) profileWhere.userId = q.artisanId; if (q.q?.trim()) profileWhere.OR = [{ brandName: { contains: q.q.trim(), mode: 'insensitive' } }, { businessName: { contains: q.q.trim(), mode: 'insensitive' } }, { user: { name: { contains: q.q.trim(), mode: 'insensitive' } } }];
    const allRows = await this.prisma.artisanProfile.findMany({ where: profileWhere, orderBy: { createdAt: q.dir === 'asc' ? 'asc' : 'desc' }, select: { userId: true, createdAt: true, status: true, rating: true, reviewCount: true, brandName: true, businessName: true, user: { select: { name: true, updatedAt: true } } } });
    const total = allRows.length; const rows = allRows.slice((page - 1) * pageSize, page * pageSize); const ids = allRows.map(a => a.userId); const products = await this.prisma.product.findMany({ where: { providerId: { in: ids }, ...activeProductWhere }, select: { id: true, providerId: true, status: true, updatedAt: true } }); const all = await this.productMetrics(products.map(p => p.id), q); const eventRows = await this.prisma.userBehaviourEvent.findMany({ where: { eventType: 'artisan_view', entityType: 'artisan', entityId: { in: ids.map(String) }, ...(from ? { createdAt: from } : {}) }, select: { entityId: true, sessionId: true, createdAt: true } });
    const toData = (a: any) => { const ps = products.filter(p => p.providerId === a.userId); const values = ps.map(p => all.get(p.id)).filter(Boolean); const events = eventRows.filter(e => Number(e.entityId) === a.userId); const orderCount = values.reduce((n, m) => n + m.orders, 0); const completedCount = values.reduce((n, m) => n + m.completedOrders, 0); return { id: a.userId, name: a.brandName || a.businessName || a.user.name || `Artisan #${a.userId}`, onboardedAt: a.createdAt, status: a.status, totalProducts: ps.length, approvedProducts: ps.filter(p => p.status === 'approved').length, profileViews: events.length ? events.length : null, uniqueProfileViews: events.length ? new Set(events.map(e => e.sessionId)).size : null, orders: orderCount, completedOrders: completedCount, reviewCount: a.reviewCount ?? null, averageRating: a.rating ?? null, disputes: values.reduce((n, m) => n + m.disputes, 0), lastProfileInteractionAt: events.length ? events.reduce((x, e) => e.createdAt > x ? e.createdAt : x, events[0].createdAt) : null, lastProductUpdateAt: ps.length ? ps.reduce((x, p) => p.updatedAt > x ? p.updatedAt : x, ps[0].updatedAt) : null, lastLoginAt: null }; };
    const allData = allRows.map(toData); if (q.sort) { const direction = q.dir === 'asc' ? 1 : -1; allData.sort((a: any, b: any) => { const av = a[q.sort!]; const bv = b[q.sort!]; if (av == null && bv == null) return 0; if (av == null) return 1; if (bv == null) return -1; return (av < bv ? -1 : av > bv ? 1 : 0) * direction; }); } const data = allData.slice((page - 1) * pageSize, page * pageSize);
    // “Active” means an artisan profile currently marked active/approved, not merely a login.
    const summary: any = { totalArtisans: total, newArtisans: from ? allRows.filter(a => a.createdAt >= (from as any).gte).length : 0, activeArtisans: allData.filter(a => ['active', 'approved'].includes(a.status)).length, totalProducts: allData.reduce((n, a) => n + a.totalProducts, 0), approvedProducts: allData.reduce((n, a) => n + a.approvedProducts, 0), profileViews: allData.some(a => a.profileViews !== null) ? allData.reduce((n, a) => n + (a.profileViews ?? 0), 0) : null, orders: allData.reduce((n, a) => n + a.orders, 0), completedOrders: allData.reduce((n, a) => n + a.completedOrders, 0), reviewCount: allData.reduce((n, a) => n + (a.reviewCount ?? 0), 0), disputes: allData.reduce((n, a) => n + a.disputes, 0) }; const rated = allData.filter(a => typeof a.averageRating === 'number'); summary.averageRating = rated.length ? rated.reduce((n, a) => n + a.averageRating, 0) / rated.length : null;
    const trend = new Map<string, any>(); const bucket = (date: Date) => { const key = day(date); const row = trend.get(key) ?? { date: key, profileViews: 0, orders: 0, newArtisans: 0 }; trend.set(key, row); return row; };
    for (const e of eventRows) bucket(e.createdAt).profileViews++;
    for (const a of allRows) if (!from || a.createdAt >= (from as any).gte) bucket(a.createdAt).newArtisans++;
    if (products.length) { const orderRows = await this.prisma.order.findMany({ where: { productId: { in: products.map(p => p.id) }, isTestOrder: false, ...(from ? { createdAt: from } : {}) }, select: { createdAt: true } }); for (const o of orderRows) bucket(o.createdAt).orders++; }
    if (q.from && q.to) { for (let cursor = new Date(`${q.from}T00:00:00.000Z`); cursor <= new Date(`${q.to}T00:00:00.000Z`); cursor.setUTCDate(cursor.getUTCDate() + 1)) bucket(cursor); }
    return { summary, trend: [...trend.values()].sort((a, b) => a.date.localeCompare(b.date)), data, pagination: { page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)), totalItems: total } };
  }
  async adminArtisan(id: number, q: PerformanceQuery) { const result = await this.adminArtisans({ ...q, page: 1, pageSize: 1, artisanId: id }); if (!result.data[0]) throw new NotFoundException('Artisan not found'); return { metrics: result.data[0], trend: result.trend }; }
}
