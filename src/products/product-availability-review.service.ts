import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { AccessTokenPayload } from '../auth/types/jwt-payload';

const REVIEW_DAYS = 30;

@Injectable()
export class ProductAvailabilityReviewService {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  async ensureSchedule(productId: number, createdAt = new Date()) {
    return this.prisma.productReviewSchedule.upsert({
      where: { productId },
      create: { productId, nextReviewAt: new Date(createdAt.getTime() + REVIEW_DAYS * 86400000) },
      update: {},
    });
  }

  @Cron('0 3 * * *', { timeZone: process.env.APP_TIMEZONE || 'Africa/Lagos' })
  async issueDueReviewRequests() {
    const now = new Date();
    // Backfill schedules for legacy products without inventing review history.
    const unscheduled = await this.prisma.product.findMany({
      where: { deletedAt: null, reviewSchedule: null },
      select: { id: true, createdAt: true },
      take: 500,
    });
    for (const product of unscheduled) await this.ensureSchedule(product.id, product.createdAt);
    const due = await this.prisma.productReviewSchedule.findMany({
      where: { nextReviewAt: { lte: now }, status: { not: 'requested' }, product: { deletedAt: null } },
      include: { product: { select: { id: true, name: true, providerId: true, artisanId: true } } },
      take: 500,
    });
    let issued = 0;
    for (const row of due) {
      const artisanId = row.product.artisanId ?? row.product.providerId;
      if (!artisanId) continue;
      const request = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.productReviewSchedule.updateMany({
          where: { id: row.id, status: { not: 'requested' }, nextReviewAt: { lte: now } },
          data: { status: 'requested', lastRequestIssuedAt: now },
        });
        if (!locked.count) return false;
        await tx.productReviewHistory.create({ data: { scheduleId: row.id, artisanId, requestedAt: now } });
        return true;
      });
      if (!request) continue;
      await this.notifications.create({ userId: artisanId, type: 'system', title: 'Product availability review due', body: `Please confirm that ${row.product.name} is still available.`, link: `/artisan/dashboard?tab=products&productId=${row.product.id}`, idempotencyKey: `product-review:${row.id}:${now.toISOString().slice(0, 10)}` });
      issued++;
    }
    return { issued };
  }

  async confirm(productId: number, user: AccessTokenPayload, response: Record<string, unknown>) {
    const row = await this.prisma.productReviewSchedule.findUnique({ where: { productId }, include: { product: { select: { providerId: true, artisanId: true } } } });
    if (!row) throw new NotFoundException('Review schedule not found');
    if (row.product.providerId !== user.sub && row.product.artisanId !== user.sub) throw new ForbiddenException('Forbidden');
    const now = new Date();
    const next = new Date(now.getTime() + REVIEW_DAYS * 86400000);
    return this.prisma.$transaction(async (tx) => {
      await tx.productReviewHistory.updateMany({ where: { scheduleId: row.id, status: 'requested', respondedAt: null }, data: { status: 'confirmed', response: response as any, respondedAt: now } });
      return tx.productReviewSchedule.update({ where: { id: row.id }, data: { status: 'scheduled', lastReviewedAt: now, lastArtisanConfirmedAt: now, nextReviewAt: next } });
    });
  }
}
