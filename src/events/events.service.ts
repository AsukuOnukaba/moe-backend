import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { CreateEventDto } from './dto/create-event.dto';

const DEDUPE_WINDOW_MS = 5 * 60 * 1000;
const MAX_METADATA_JSON_CHARS = 2000;

/** Public demand thresholds (documented single source of truth). */
export const DEMAND_THRESHOLDS = {
  viewsTodayHigh: 10,
  viewsWeekHigh: 50,
  viewsTodayShowBadge: 3,
} as const;

@Injectable()
export class EventsService {
  constructor(private readonly prisma: PrismaService) {}

  async track(dto: CreateEventDto, userId: number | null) {
    if (dto.metadata != null) {
      const size = JSON.stringify(dto.metadata).length;
      if (size > MAX_METADATA_JSON_CHARS) {
        throw new HttpException(
          { message: 'metadata too large', code: 'VALIDATION_ERROR' },
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const since = new Date(Date.now() - DEDUPE_WINDOW_MS);
    const duplicate = await this.prisma.userBehaviourEvent.findFirst({
      where: dto.entityId
        ? {
            sessionId: dto.sessionId,
            eventType: dto.eventType,
            entityId: dto.entityId,
            createdAt: { gte: since },
          }
        : {
            sessionId: dto.sessionId,
            eventType: dto.eventType,
            entityId: null,
            createdAt: { gte: since },
          },
      select: { id: true },
    });
    if (duplicate) {
      // Idempotent no-op within the window
      return;
    }

    await this.prisma.userBehaviourEvent.create({
      data: {
        userId: userId ?? undefined,
        sessionId: dto.sessionId,
        eventType: dto.eventType,
        entityType: dto.entityType,
        entityId: dto.entityId,
        metadata: dto.metadata as object | undefined,
      },
    });
  }

  async adminSummary() {
    const now = new Date();
    const d1 = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const d7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [last24h, last7d, byType24h, byType7d, total24h, total7d] =
      await Promise.all([
        this.aggregateEntityEventsSince(d1),
        this.aggregateEntityEventsSince(d7),
        this.aggregateByEventTypeSince(d1),
        this.aggregateByEventTypeSince(d7),
        this.prisma.userBehaviourEvent.count({
          where: { createdAt: { gte: d1 } },
        }),
        this.prisma.userBehaviourEvent.count({
          where: { createdAt: { gte: d7 } },
        }),
      ]);

    const rows = [...last24h, ...last7d];
    const productIds = rows.filter((r) => r.entityType === 'product').map((r) => Number(r.entityId)).filter(Number.isFinite);
    const artisanIds = rows.filter((r) => r.entityType === 'artisan').map((r) => Number(r.entityId)).filter(Number.isFinite);
    const [products, artisans] = await Promise.all([
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true } }) : [],
      artisanIds.length ? this.prisma.user.findMany({ where: { id: { in: artisanIds } }, select: { id: true, name: true, artisanProfile: { select: { brandName: true, businessName: true } } } }) : [],
    ]);
    const productNames = new Map<string, string>(products.map((p) => [String(p.id), p.name] as [string, string]));
    const artisanNames = new Map<string, string>(artisans.map((a) => [String(a.id), a.artisanProfile?.brandName || a.artisanProfile?.businessName || a.name] as [string, string]));
    const enrich = (r: typeof last24h[number]) => ({ ...r, ...(r.entityType === 'product' ? { entityName: productNames.get(String(r.entityId)) ?? null } : {}), ...(r.entityType === 'artisan' ? { entityName: artisanNames.get(String(r.entityId)) ?? null } : {}) });
    return {
      last24h: last24h.map(enrich),
      last7d: last7d.map(enrich),
      totals: { last24h: total24h, last7d: total7d },
      byEventType: { last24h: byType24h, last7d: byType7d },
      trackedEventTypes: [
        'product_view',
        'artisan_view',
        'search',
        'add_to_cart',
        'wishlist_add',
        'category_browse',
        'filter_applied',
      ],
      demandThresholds: DEMAND_THRESHOLDS,
    };
  }

  async productViewStats(productId: number) {
    const startOfUtcDay = new Date();
    startOfUtcDay.setUTCHours(0, 0, 0, 0);
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const entityId = String(productId);

    const [viewsToday, viewsThisWeek] = await Promise.all([
      this.prisma.userBehaviourEvent.count({
        where: {
          eventType: 'product_view',
          entityId,
          createdAt: { gte: startOfUtcDay },
        },
      }),
      this.prisma.userBehaviourEvent.count({
        where: {
          eventType: 'product_view',
          entityId,
          createdAt: { gte: weekAgo },
        },
      }),
    ]);

    const isHighDemand =
      viewsToday > DEMAND_THRESHOLDS.viewsTodayHigh ||
      viewsThisWeek > DEMAND_THRESHOLDS.viewsWeekHigh;

    return { viewsToday, viewsThisWeek, isHighDemand };
  }

  /** Top entity-scoped discovery events (product/artisan views) for ranking tables. */
  private async aggregateEntityEventsSince(since: Date) {
    const rows = await this.prisma.userBehaviourEvent.groupBy({
      by: ['entityType', 'entityId', 'eventType'],
      where: {
        createdAt: { gte: since },
        eventType: { in: ['product_view', 'artisan_view'] },
        entityId: { not: null },
      },
      _count: { _all: true },
      orderBy: { _count: { entityId: 'desc' } },
      take: 100,
    });
    return rows.map((r) => ({
      entityType: r.entityType,
      entityId: r.entityId,
      eventType: r.eventType,
      count: r._count._all,
    }));
  }

  /** Counts for every event type (search, cart, wishlist, views, …). */
  private async aggregateByEventTypeSince(since: Date) {
    const rows = await this.prisma.userBehaviourEvent.groupBy({
      by: ['eventType'],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
      orderBy: { _count: { eventType: 'desc' } },
    });
    return rows.map((r) => ({
      eventType: r.eventType,
      count: r._count._all,
    }));
  }
}
