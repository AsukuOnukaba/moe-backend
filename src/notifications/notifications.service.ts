import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AccessTokenPayload } from '../auth/types/jwt-payload';
import { PrismaService } from '../database/prisma.service';

export type NotificationType =
  | 'order_update'
  | 'message'
  | 'promotion'
  | 'system'
  | 'product_removed_by_admin'
  | 'account_status';

export type CreateNotificationInput = {
  userId: number;
  type: NotificationType;
  title: string;
  body: string;
  link?: string | null;
  idempotencyKey: string;
  /** Max plain-text body length (default 140). Message previews use 80. */
  bodyMaxLength?: number;
};

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  private truncatePlainText(text: string, maxLength: number) {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (trimmed.length <= maxLength) return trimmed;
    return `${trimmed.slice(0, maxLength - 1)}…`;
  }

  private toDto(row: {
    id: number;
    userId: number;
    type: string;
    title: string;
    body: string;
    read: boolean;
    link: string | null;
    createdAt: Date;
  }) {
    return {
      id: row.id,
      userId: row.userId,
      type: row.type,
      title: row.title,
      body: row.body,
      read: row.read,
      link: row.link,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async create(input: CreateNotificationInput) {
    const bodyMaxLength = input.bodyMaxLength ?? 140;
    const data = {
      userId: input.userId,
      type: input.type,
      title: input.title.trim(),
      body: this.truncatePlainText(input.body, bodyMaxLength),
      link: input.link ?? null,
      idempotencyKey: input.idempotencyKey,
    };

    try {
      const row = await this.prisma.notification.create({ data });
      return this.toDto(row);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.notification.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        return existing ? this.toDto(existing) : null;
      }
      throw error;
    }
  }

  async notifyOrderCreated(customerId: number, orderId: number) {
    return this.create({
      userId: customerId,
      type: 'order_update',
      title: 'Order placed',
      body: `Your order #${orderId} has been received.`,
      link: `/marketplace/orders/${orderId}`,
      idempotencyKey: `order:${orderId}:created`,
    });
  }

  humanOrderStatus(status: string) {
    const normalized = status.trim().toLowerCase();
    const labels: Record<string, string> = {
      pending: 'pending',
      confirmed: 'confirmed',
      awaiting_payment: 'awaiting payment',
      in_progress: 'in production',
      in_production: 'in production',
      approved: 'approved',
      shipped: 'shipped',
      delivered: 'delivered',
      cancelled: 'cancelled',
      rejected: 'rejected',
      paid: 'paid',
      refunded: 'refunded',
    };
    return labels[normalized] ?? normalized.replace(/_/g, ' ');
  }

  async notifyOrderStatusChange(
    customerId: number,
    orderId: number,
    newStatus: string,
  ) {
    const humanStatus = this.humanOrderStatus(newStatus);
    return this.create({
      userId: customerId,
      type: 'order_update',
      title: `Order ${humanStatus}`,
      body: `Order #${orderId} is now ${humanStatus}.`,
      link: `/marketplace/orders/${orderId}`,
      idempotencyKey: `order:${orderId}:status:${newStatus.trim().toLowerCase()}`,
    });
  }

  async notifyArtisanAccountStatus(input: {
    userId: number;
    status: 'approved' | 'rejected' | 'pending';
    brandName?: string | null;
    reason?: string | null;
  }) {
    const reasonSuffix = input.reason?.trim()
      ? ` Reason: ${input.reason.trim()}`
      : '';

    const copy: Record<
      'approved' | 'rejected' | 'pending',
      { title: string; body: string }
    > = {
      approved: {
        title: 'Account approved',
        body: 'Your artisan account has been approved. You can now list products on MOE Africa.',
      },
      rejected: {
        title: 'Account not approved',
        body: `Your artisan account application was not approved. Please contact support for more information.${reasonSuffix}`,
      },
      pending: {
        title: 'Account under review',
        body: 'Your artisan account is under review. We will notify you once a decision has been made.',
      },
    };

    const { title, body } = copy[input.status];
    return this.create({
      userId: input.userId,
      type: 'account_status',
      title,
      body,
      link: '/artisan/dashboard',
      idempotencyKey: `artisan:${input.userId}:status:${input.status}:${Date.now()}`,
    });
  }

  async notifyProductRemovedByAdmin(input: {
    artisanUserId: number;
    productId: number;
    productName: string;
    reason?: string;
  }) {
    const reasonSuffix = input.reason?.trim()
      ? ` Reason: ${input.reason.trim()}`
      : '';
    return this.create({
      userId: input.artisanUserId,
      type: 'product_removed_by_admin',
      title: 'Product removed',
      body: `"${input.productName}" was permanently removed by an administrator.${reasonSuffix}`,
      link: '/artisan/dashboard?tab=products',
      idempotencyKey: `product:${input.productId}:removed_by_admin`,
    });
  }

  async notifyNewMessage(input: {
    recipientId: number;
    senderName: string;
    content: string;
    conversationId: number;
    messageId: number;
  }) {
    const conversationId = Number(input.conversationId);
    const link =
      Number.isFinite(conversationId) && conversationId > 0
        ? `/marketplace/messages/${conversationId}`
        : '/marketplace/messages';

    return this.create({
      userId: input.recipientId,
      type: 'message',
      title: `New message from ${input.senderName}`,
      body: input.content,
      link,
      idempotencyKey: `message:${input.messageId}`,
      bodyMaxLength: 80,
    });
  }

  conversationMessageLink(conversationId: number) {
    return `/marketplace/messages/${conversationId}`;
  }

  async deleteMessageNotificationsForConversations(conversationIds: number[]) {
    if (conversationIds.length === 0) return 0;

    const links = conversationIds.map((id) => this.conversationMessageLink(id));
    const result = await this.prisma.notification.deleteMany({
      where: {
        type: 'message',
        link: { in: links },
      },
    });
    return result.count;
  }

  async list(user: AccessTokenPayload, query: Record<string, unknown>) {
    const page = Math.max(1, Number(query?.page ?? 1));
    const pageSize = Math.max(1, Math.min(100, Number(query?.pageSize ?? 20)));
    const skip = (page - 1) * pageSize;

    const unreadOnly =
      query?.unread === true ||
      query?.unread === 'true' ||
      query?.unread === '1';
    const where = {
      userId: user.sub,
      ...(unreadOnly ? { read: false } : {}),
    };
    const [totalItems, rows] = await Promise.all([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
    ]);

    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));

    return {
      data: rows.map((row) => this.toDto(row)),
      pagination: { page, pageSize, totalPages, totalItems },
    };
  }

  async markRead(user: AccessTokenPayload, id: number) {
    const row = await this.prisma.notification.findFirst({
      where: { id, userId: user.sub },
    });
    if (!row) {
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });
    }

    const updated = await this.prisma.notification.update({
      where: { id: row.id },
      data: { read: true },
    });
    return this.toDto(updated);
  }

  async markAllRead(user: AccessTokenPayload) {
    await this.prisma.notification.updateMany({
      where: { userId: user.sub, read: false },
      data: { read: true },
    });
    return { success: true };
  }

  // ─── Order readiness (Phase 1) ────────────────────────────

  private readinessArtisanLink(orderId: number) {
    return `/artisan/dashboard?tab=orders&orderView=new&readinessOrderId=${orderId}`;
  }

  private readinessAdminLink(orderId: number) {
    return `/admin/orders?readiness=1&orderId=${orderId}`;
  }

  async notifyReadinessAssigned(
    artisanId: number,
    orderId: number,
    productName: string,
    deadline: Date,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'New order assigned',
      body: `"${productName}" needs a readiness response by ${deadline.toLocaleString()}.`,
      link: this.readinessArtisanLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:assigned`,
    });
  }

  async notifyReadinessReminder(
    artisanId: number,
    orderId: number,
    productName: string,
    deadline: Date,
    hourMark: 12 | 20,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Readiness response due soon',
      body: `"${productName}" response deadline is ${deadline.toLocaleString()}.`,
      link: this.readinessArtisanLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:reminder:${hourMark}h`,
    });
  }

  async notifyReadinessOverdue(
    adminId: number,
    orderId: number,
    productName: string,
    artisanName: string,
  ) {
    return this.create({
      userId: adminId,
      type: 'order_update',
      title: 'Artisan response overdue',
      body: `${artisanName} has not submitted readiness for "${productName}" (#${orderId}).`,
      link: this.readinessAdminLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:overdue:admin:${adminId}`,
    });
  }

  async notifyReadinessOverdueArtisan(
    artisanId: number,
    orderId: number,
    productName: string,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Readiness response overdue',
      body: `Your readiness response for "${productName}" is overdue. Please submit as soon as possible.`,
      link: this.readinessArtisanLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:overdue:artisan`,
    });
  }

  async notifyReadinessSubmitted(
    adminId: number,
    orderId: number,
    productName: string,
    assessmentId: number,
  ) {
    return this.create({
      userId: adminId,
      type: 'order_update',
      title: 'Readiness submitted',
      body: `An artisan submitted readiness for "${productName}" (#${orderId}).`,
      link: this.readinessAdminLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:submitted:${assessmentId}:admin:${adminId}`,
    });
  }

  async notifyReadinessApproved(
    artisanId: number,
    orderId: number,
    productName: string,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Readiness approved',
      body: `Your readiness for "${productName}" was approved. Awaiting initial payout before production can start.`,
      link: this.readinessArtisanLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:approved`,
    });
  }

  async notifyReadinessChangesRequested(
    artisanId: number,
    orderId: number,
    productName: string,
    reason: string,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Readiness changes requested',
      body: `Please revise readiness for "${productName}". ${reason}`.trim(),
      link: this.readinessArtisanLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:changes_requested:${Date.now()}`,
    });
  }

  async notifyReadinessRejected(
    artisanId: number,
    orderId: number,
    productName: string,
    reason: string,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Readiness rejected',
      body: `Readiness for "${productName}" was rejected. ${reason}`.trim(),
      link: this.readinessArtisanLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:rejected`,
    });
  }

  async notifyReadinessDeadlineExtended(
    artisanId: number,
    orderId: number,
    productName: string,
    deadline: Date,
    hours: number,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Response deadline extended',
      body: `"${productName}" deadline extended by ${hours}h to ${deadline.toLocaleString()}.`,
      link: this.readinessArtisanLink(orderId),
      idempotencyKey: `order:${orderId}:readiness:extended:${deadline.toISOString()}`,
    });
  }

  async notifyArtisanPayoutVerified(
    artisanId: number,
    orderId: number,
    productName: string,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Initial payout verified',
      body: `Initial funding for "${productName}" is verified. You can Start Work.`,
      link: this.readinessArtisanLink(orderId),
      idempotencyKey: `order:${orderId}:artisan-payout:verified`,
    });
  }

  async notifyProductionStarted(
    artisanId: number,
    orderId: number,
    productName: string,
    deadline: Date,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Production started',
      body: `Work started on "${productName}". Production deadline: ${deadline.toLocaleString()}.`,
      link: `/artisan/dashboard?tab=orders&orderView=pending`,
      idempotencyKey: `order:${orderId}:production:started`,
    });
  }

  async notifyProductionProgress(
    adminId: number,
    orderId: number,
    productName: string,
  ) {
    return this.create({
      userId: adminId,
      type: 'order_update',
      title: 'Production progress update',
      body: `Artisan posted progress on "${productName}" (#${orderId}).`,
      link: `/admin/orders?production=1&orderId=${orderId}`,
      idempotencyKey: `order:${orderId}:production:progress:${Date.now()}:admin:${adminId}`,
    });
  }

  async notifyProductionDeadlineExtended(
    artisanId: number,
    orderId: number,
    productName: string,
    deadline: Date,
    hours: number,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Production deadline extended',
      body: `"${productName}" deadline extended by ${hours}h to ${deadline.toLocaleString()}.`,
      link: `/artisan/dashboard?tab=orders&orderView=pending`,
      idempotencyKey: `order:${orderId}:production:extended:${deadline.toISOString()}`,
    });
  }

  async notifyProductionOverdueArtisan(
    artisanId: number,
    orderId: number,
    productName: string,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Production overdue',
      body: `"${productName}" is past its production deadline. Please update progress or submit for review.`,
      link: `/artisan/dashboard?tab=orders&orderView=pending`,
      idempotencyKey: `order:${orderId}:production:overdue:artisan`,
    });
  }

  async notifyProductionOverdueAdmin(
    adminId: number,
    orderId: number,
    productName: string,
  ) {
    return this.create({
      userId: adminId,
      type: 'order_update',
      title: 'Production overdue',
      body: `"${productName}" (#${orderId}) is past its production deadline.`,
      link: `/admin/orders?production=1&orderId=${orderId}`,
      idempotencyKey: `order:${orderId}:production:overdue:admin:${adminId}`,
    });
  }

  async notifyProductionHalfway(
    artisanId: number,
    orderId: number,
    productName: string,
    deadline: Date,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: 'Production midpoint',
      body: `"${productName}" is halfway to deadline ${deadline.toLocaleString()}.`,
      link: `/artisan/dashboard?tab=orders&orderView=pending`,
      idempotencyKey: `order:${orderId}:production:reminder_50`,
    });
  }

  async notifyQualitySubmitted(
    adminId: number,
    orderId: number,
    productName: string,
  ) {
    return this.create({
      userId: adminId,
      type: 'order_update',
      title: 'Quality review submitted',
      body: `Artisan submitted "${productName}" (#${orderId}) for quality review.`,
      link: `/admin/orders?quality=1&orderId=${orderId}`,
      idempotencyKey: `order:${orderId}:quality:submitted:admin:${adminId}:${Date.now()}`,
    });
  }

  async notifyQualityDecision(
    artisanId: number,
    orderId: number,
    productName: string,
    decision: string,
    reason: string,
  ) {
    return this.create({
      userId: artisanId,
      type: 'order_update',
      title: `Quality review: ${decision.replace(/_/g, ' ')}`,
      body: `"${productName}" — ${reason}`.trim(),
      link: `/artisan/dashboard?tab=orders&orderView=pending`,
      idempotencyKey: `order:${orderId}:quality:${decision}:${Date.now()}`,
    });
  }

  async notifyDeliveryStatus(
    userId: number,
    orderId: number,
    productName: string,
    status: string,
  ) {
    return this.create({
      userId,
      type: 'order_update',
      title: 'Delivery update',
      body: `"${productName}" delivery status: ${status.replace(/_/g, ' ')}.`,
      link: `/marketplace/orders/${orderId}`,
      idempotencyKey: `order:${orderId}:delivery:${status}`,
    });
  }
}
