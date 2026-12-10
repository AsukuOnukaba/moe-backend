import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import type { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { activeProductWhere } from '../common/active-product';
import { productToDto } from '../common/product-mapper';
import { CartService } from '../customers/cart.service';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { OrdersService } from '../orders/orders.service';
import { EmailService } from '../email/email.service';
import { ArtisanVerificationService } from '../artisans/artisan-verification.service';
import { normalizeProductCategory } from '../common/product-categories';
import { toStringList } from '../common/string-list';
import { ProductVariationsService } from '../artisans/product-variations.service';
import { ProductSizingService, validateSizeProfiles } from '../artisans/product-sizing.service';
import {
  genuineArtisanReviewScope,
  genuineOrderScope,
  genuineProductReviewScope,
} from '../common/genuine-data';
import type { CreateAdminArtisanDto } from './dto/create-admin-artisan.dto';
import type { CreateAdminProductDto } from './dto/create-admin-product.dto';
import type { ProductSizeProfileInputDto } from '../artisans/dto/product-sizing.dto';
import {
  AUDIENCE_REQUIRED_CATEGORIES,
  inferAudienceSuggestion,
  normalizeProductAudiences,
  requiresAudienceClassification,
} from '../products/product-audience';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly notifications: NotificationsService,
    private readonly cart: CartService,
    private readonly email: EmailService,
    private readonly verification: ArtisanVerificationService,
    private readonly variations: ProductVariationsService,
    private readonly sizing: ProductSizingService,
    private readonly config: ConfigService,
  ) {}

  private splitCustomerName(fullName: string) {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return { firstName: 'Customer', lastName: '' };
    if (parts.length === 1) return { firstName: parts[0], lastName: '' };
    return {
      firstName: parts[0],
      lastName: parts.slice(1).join(' '),
    };
  }

  async dashboard() {
    const [
      totalUsers,
      totalArtisans,
      artisansPending,
      artisansApproved,
      artisansRejected,
      totalProducts,
      productsPending,
      productsApproved,
      productsRejected,
      totalOrders,
      sections,
      scoredArtisans,
      latestScore,
    ] = await Promise.all([
      this.prisma.user.count({ where: { isTestUser: false } }),
      this.prisma.artisanProfile.count({ where: { status: { not: 'deleted' }, user: { isTestUser: false } } }),
      this.prisma.artisanProfile.count({ where: { status: 'pending', user: { isTestUser: false } } }),
      this.prisma.artisanProfile.count({ where: { status: 'approved', user: { isTestUser: false } } }),
      this.prisma.artisanProfile.count({ where: { status: 'rejected', user: { isTestUser: false } } }),
      this.prisma.product.count({ where: { ...activeProductWhere, provider: { isTestUser: false } } }),
      this.prisma.product.count({ where: { status: 'pending', ...activeProductWhere, provider: { isTestUser: false } } }),
      this.prisma.product.count({ where: { status: 'approved', ...activeProductWhere, provider: { isTestUser: false } } }),
      this.prisma.product.count({ where: { status: 'rejected', ...activeProductWhere, provider: { isTestUser: false } } }),
      this.prisma.order.count({ where: genuineOrderScope }),
      this.prisma.curatedSection.findMany({
        include: {
          _count: { select: { items: { where: { isActive: true } } } },
        },
        orderBy: { sectionKey: 'asc' },
      }),
      this.prisma.artisanScore.count(),
      this.prisma.artisanScore.findFirst({
        orderBy: { lastCalculatedAt: 'desc' },
        select: { lastCalculatedAt: true },
      }),
    ]);

    return {
      totalUsers,
      totalArtisans,
      artisansByStatus: {
        pending: artisansPending,
        approved: artisansApproved,
        rejected: artisansRejected,
      },
      totalProducts,
      productsByStatus: {
        pending: productsPending,
        approved: productsApproved,
        rejected: productsRejected,
      },
      totalOrders,
      curation: {
        sections: sections.map((s) => ({
          sectionKey: s.sectionKey,
          label: s.label,
          isActive: s.isActive,
          activeItemCount: s._count.items,
          updatedAt: s.updatedAt,
        })),
      },
      scoring: {
        scoredArtisans,
        lastCalculatedAt: latestScore?.lastCalculatedAt ?? null,
      },
    };
  }

  async listArtisans(page: number, pageSize: number, status?: string) {
    const skip = (page - 1) * pageSize;
    // Soft-deleted artisans (status=deleted) are hidden unless explicitly requested
    const where = status
      ? { status }
      : { status: { not: 'deleted' } };
    const [totalItems, items] = await Promise.all([
      this.prisma.artisanProfile.count({ where }),
      this.prisma.artisanProfile.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { user: true },
      }),
    ]);

    return {
      data: items.map((a) => ({
        id: a.userId,
        status: a.status,
        name: a.user.name,
        email: a.user.email,
        brandName: a.brandName,
        businessName: a.businessName,
        category: a.category,
        serviceCategories: a.serviceCategories ?? [],
        country: a.country,
        state: a.state,
        city: a.city,
        location: a.location,
        createdAt: a.createdAt.toISOString(),
      })),
      pagination: {
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(totalItems / pageSize)),
        totalItems,
      },
    };
  }

  async getArtisan(id: number) {
    const profile = await this.prisma.artisanProfile.findUnique({
      where: { userId: id },
      include: { user: true },
    });
    if (!profile || profile.status === 'deleted') {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const [productCount, orderCount, reviewRows, documents] =
      await Promise.all([
        this.prisma.product.count({
          where: { providerId: id, ...activeProductWhere },
        }),
        this.prisma.order.count({ where: { providerId: id, ...genuineOrderScope } }),
        this.prisma.artisanReview.findMany({
          where: { artisanId: id, ...genuineArtisanReviewScope },
          include: { customer: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
        }),
        this.verification.listForAdmin(id),
      ]);

    const { passwordHash: _, ...user } = profile.user;

    return {
      artisanProfile: {
        userId: profile.userId,
        brandName: profile.brandName,
        firstName: profile.firstName,
        lastName: profile.lastName,
        about: profile.about,
        description: profile.description,
        country: profile.country,
        address: profile.address,
        city: profile.city,
        state: profile.state,
        location: profile.location,
        category: profile.category,
        styleTags: profile.styleTags,
        serviceCategories: Array.isArray(profile.serviceCategories)
          ? profile.serviceCategories
          : [],
        heroImage: profile.heroImage,
        storeImageUrl: profile.storeImageUrl,
        coverImageUrl: profile.coverImageUrl,
        images: profile.images,
        status: profile.status,
        rejectionReason: profile.rejectionReason,
        verified: profile.verified,
        featured: profile.featured,
        rating: profile.rating,
        reviewCount: profile.reviewCount,
        createdAt: profile.createdAt.toISOString(),
        updatedAt: profile.updatedAt.toISOString(),
      },
      businessProfile: {
        businessName: profile.businessName,
        paymentSchedule: profile.paymentSchedule,
        depositPercentage: profile.depositPercentage,
        refundPolicy: profile.refundPolicy,
        acceptedPaymentMethods: profile.acceptedPaymentMethods,
        installmentsAvailable: profile.installmentsAvailable,
        installmentDetails: profile.installmentDetails,
        customOrdersEnabled: profile.customOrdersEnabled,
        rushOrderEnabled: profile.rushOrderEnabled,
        rushOrderSurchargePercent: profile.rushOrderSurchargePercent,
        estimatedDeliveryDays: profile.estimatedDeliveryDays,
      },
      isCustomOrderEligible:
        profile.isCustomOrderEligible ?? profile.customOrdersEnabled ?? false,
      customOrderApprovedAt: profile.customOrderApprovedAt
        ? profile.customOrderApprovedAt.toISOString()
        : null,
      customOrderApprovedBy: profile.customOrderApprovedBy,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        createdAt: user.createdAt.toISOString(),
      },
      productCount,
      orderCount,
      /** Embedded so admin detail can render docs without a second call. */
      documents: documents.data,
      verificationDocuments: documents.data,
      reviews: reviewRows.map((r) => {
        const names = this.splitCustomerName(r.customer.name);
        return {
          id: r.id,
          rating: r.rating,
          comment: r.comment,
          customerFirstName: names.firstName,
          customerLastName: names.lastName,
          createdAt: r.createdAt.toISOString(),
        };
      }),
    };
  }

  async createArtisan(dto: CreateAdminArtisanDto) {
    const email = dto.email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new BadRequestException({
        message: 'Email already in use',
        code: 'VALIDATION_ERROR',
      });
    }

    const password = dto.password;
    const passwordHash = await bcrypt.hash(password, 12);
    const fullName = `${dto.firstName.trim()} ${dto.lastName.trim()}`.trim();

    const user = await this.prisma.user.create({
      data: {
        name: fullName,
        email,
        passwordHash,
        status: 'active',
      },
    });

    await this.prisma.role.upsert({
      where: { name: 'artisan' },
      update: {},
      create: { name: 'artisan' },
    });
    const roleRow = await this.prisma.role.findUnique({ where: { name: 'artisan' } });
    if (roleRow) {
      await this.prisma.userRole.create({
        data: { userId: user.id, roleId: roleRow.id },
      });
    }

    const profile = await this.prisma.artisanProfile.create({
      data: {
        userId: user.id,
        firstName: dto.firstName.trim(),
        lastName: dto.lastName.trim(),
        brandName: dto.businessName.trim(),
        businessName: dto.businessName.trim(),
        country: dto.country?.trim() || null,
        state: dto.state?.trim() || null,
        city: dto.city?.trim() || null,
        serviceCategories: toStringList(dto.serviceCategories ?? []),
        status: 'pending',
      },
    });

    await this.email.sendArtisanWelcome({
      email,
      firstName: dto.firstName.trim(),
      temporaryPassword: password,
    });

    const { passwordHash: _, ...safeUser } = user;
    return {
      user: {
        ...safeUser,
        createdAt: safeUser.createdAt.toISOString(),
        updatedAt: safeUser.updatedAt.toISOString(),
      },
      artisanProfile: {
        userId: profile.userId,
        status: profile.status,
        businessName: profile.businessName,
        brandName: profile.brandName,
        firstName: profile.firstName,
        lastName: profile.lastName,
        country: profile.country,
        state: profile.state,
        city: profile.city,
        serviceCategories: profile.serviceCategories,
      },
    };
  }

  async createProduct(dto: CreateAdminProductDto) {
    const artisan = await this.prisma.artisanProfile.findUnique({
      where: { userId: dto.artisanId },
      include: { user: true },
    });
    if (!artisan || artisan.status === 'deleted') {
      throw new NotFoundException({
        message: 'Artisan not found',
        code: 'RESOURCE_NOT_FOUND',
      });
    }

    const price = dto.priceMin ?? dto.price ?? 0;
    const category = dto.category ? normalizeProductCategory(dto.category) : null;
    const designedFor = normalizeProductAudiences(dto.designedFor);
    if (requiresAudienceClassification(category) && designedFor.length === 0) {
      throw new BadRequestException({
        message: 'Designed For is required for clothing and footwear products',
        code: 'PRODUCT_AUDIENCE_REQUIRED',
      });
    }
    const hasStandardSizeVariation = (dto.variationTypes ?? []).some(
      (type) => type.isEnabled !== false && ['size', 'shoe_size'].includes(type.typeName),
    );
    validateSizeProfiles(
      category,
      designedFor,
      dto.sizeProfiles,
      dto.sizeProfiles !== undefined || hasStandardSizeVariation,
    );

    const created = await this.prisma.product.create({
      data: {
        name: dto.name.trim(),
        description: dto.description?.trim() ?? null,
        category,
        productType: dto.productType?.trim() || null,
        designedFor,
        audienceClassificationStatus:
          designedFor.length > 0 ? 'classified' : 'unclassified',
        audienceClassifiedAt: designedFor.length > 0 ? new Date() : null,
        price,
        originalPrice: dto.priceMax ?? null,
        currency: dto.currency ?? 'NGN',
        images: dto.images ?? [],
        materials: dto.materials ?? null,
        tags: dto.tags ?? null,
        estimatedDelivery: dto.estimatedDelivery ?? null,
        estimatedDeliveryDays: dto.estimatedDeliveryDays ?? 7,
        providerId: dto.artisanId,
        artisanId: dto.artisanId,
        status: 'approved',
      },
    });

    if (Array.isArray(dto.variationTypes) && dto.variationTypes.length > 0) {
      await this.variations.replaceForProduct(created.id, dto.variationTypes);
    }
    if (Array.isArray(dto.sizeProfiles)) {
      await this.sizing.replaceForProduct(created.id, dto.sizeProfiles);
    }

    const withRelations = await this.prisma.product.findUnique({
      where: { id: created.id },
      include: {
        variationTypes: { include: { options: true } },
        sizeProfiles: { include: { sizes: true, fitChoices: true } },
      },
    });

    return productToDto(withRelations ?? created);
  }

  async listMessages(query: Record<string, unknown>) {
    const page = Math.max(1, Number(query?.page ?? 1));
    const pageSize = Math.max(1, Math.min(100, Number(query?.pageSize ?? 50)));

    const [conversations, contacts] = await Promise.all([
      this.prisma.conversation.findMany({
        where: { deletedAt: null },
        include: {
          customer: { select: { id: true, name: true, email: true } },
          provider: { include: { user: { select: { name: true } } } },
        },
        orderBy: { lastMessageTime: 'desc' },
        take: 500,
      }),
      this.prisma.contactMessage.findMany({
        where: { source: 'contact_us', status: { not: 'archived' } },
        orderBy: { createdAt: 'desc' },
        take: 500,
      }),
    ]);

    type Row = {
      kind: 'conversation' | 'contact_us';
      id: string;
      createdAt: string;
      payload: Record<string, unknown>;
    };

    const merged: Row[] = [
      ...conversations.map((c) => ({
        kind: 'conversation' as const,
        id: `conversation-${c.id}`,
        createdAt: (c.lastMessageTime ?? c.createdAt).toISOString(),
        payload: {
          source: 'conversation',
          conversationId: c.id,
          customerId: c.customerId,
          customerName: c.customer.name,
          customerEmail: c.customer.email,
          providerId: c.providerId,
          providerName: c.provider.user?.name ?? c.provider.brandName,
          status: c.status,
          lastMessage: c.lastMessage,
          lastMessageTime: c.lastMessageTime?.toISOString() ?? null,
        },
      })),
      ...contacts.map((m) => ({
        kind: 'contact_us' as const,
        id: `contact-${m.id}`,
        createdAt: m.createdAt.toISOString(),
        payload: {
          source: 'contact_us',
          contactMessageId: m.id,
          senderName: m.senderName,
          senderEmail: m.senderEmail,
          subject: m.subject,
          message: m.message,
          isRead: m.isRead,
        },
      })),
    ].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    const totalItems = merged.length;
    const skip = (page - 1) * pageSize;
    const pageItems = merged.slice(skip, skip + pageSize);

    return {
      data: pageItems.map((row) => ({
        id: row.id,
        kind: row.kind,
        createdAt: row.createdAt,
        ...row.payload,
      })),
      pagination: {
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(totalItems / pageSize)),
        totalItems,
      },
    };
  }

  /** Archive a Contact Us submission without deleting its audit/history rows. */
  async archiveContactMessage(id: number) {
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException({ message: 'Invalid contact message id', code: 'VALIDATION_ERROR' });
    }
    const row = await this.prisma.contactMessage.findFirst({
      where: { id, source: 'contact_us', status: { not: 'archived' } },
      select: { id: true },
    });
    if (!row) throw new NotFoundException({ message: 'Contact message not found', code: 'RESOURCE_NOT_FOUND' });
    await this.prisma.contactMessage.update({
      where: { id: row.id },
      data: { status: 'archived', isRead: true },
    });
    return { success: true, id: row.id };
  }

  listArtisanDocuments(artisanId: number) {
    return this.verification.listForAdmin(artisanId);
  }

  getArtisanDocumentFile(artisanId: number, docId: number) {
    return this.verification.getDocumentFile(artisanId, docId);
  }

  patchArtisanDocument(
    artisanId: number,
    docId: number,
    body: {
      status?: string;
      action?: string;
      notes?: string;
      adminNotes?: string;
      reason?: string;
    },
  ) {
    return this.verification.patchDocumentStatus(artisanId, docId, body);
  }

  async patchArtisanStatus(
    id: number,
    status: 'approved' | 'rejected' | 'pending',
    reason?: string,
  ) {
    if (!['approved', 'rejected', 'pending'].includes(status)) {
      throw new BadRequestException({ message: 'Invalid status', code: 'VALIDATION_ERROR' });
    }

    const existing = await this.prisma.artisanProfile.findUnique({ where: { userId: id } });
    if (!existing || existing.status === 'deleted') {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const updated = await this.prisma.artisanProfile.update({
      where: { userId: id },
      data: { status, rejectionReason: reason ?? null },
      include: { user: true },
    });

    await this.notifications.notifyArtisanAccountStatus({
      userId: updated.userId,
      status,
      brandName: updated.brandName,
      reason: reason ?? null,
    });

    const statusLabel =
      status === 'approved'
        ? 'approved'
        : status === 'rejected'
          ? 'not approved'
          : status;
    const reasonLine = reason?.trim() ? `<p>Reason: ${reason.trim()}</p>` : '';
    await this.email.send({
      to: updated.user.email,
      subject: `MOE Africa artisan account ${statusLabel}`,
      html: `
        <p>Hi ${updated.user.name},</p>
        <p>Your artisan account (${updated.brandName ?? updated.user.name}) has been <strong>${statusLabel}</strong>.</p>
        ${reasonLine}
        <p>— MOE Africa</p>
      `,
    });

    return {
      id: updated.userId,
      status: updated.status,
      rejectionReason: updated.rejectionReason,
      brandName: updated.brandName,
      email: updated.user.email,
    };
  }

  /** Marketplace "Verified" badge — independent of approval status / document review. */
  async setArtisanVerified(id: number, verified: boolean) {
    const existing = await this.prisma.artisanProfile.findUnique({
      where: { userId: id },
    });
    if (!existing || existing.status === 'deleted') {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const updated = await this.prisma.artisanProfile.update({
      where: { userId: id },
      data: { verified: Boolean(verified) },
      select: { userId: true, verified: true, brandName: true },
    });

    return {
      id: updated.userId,
      verified: updated.verified,
      brandName: updated.brandName,
    };
  }

  /**
   * Permanently remove an artisan from marketplace surfaces.
   * Soft-deletes their products (deletedAt) and marks the profile status=deleted
   * so order history snapshots stay intact. Suspends the linked user login.
   */
  async removeArtisan(artisanUserId: number, adminUserId: number, reason?: string) {
    if (artisanUserId === adminUserId) {
      throw new BadRequestException({
        message: 'You cannot delete your own account from this endpoint.',
        code: 'VALIDATION_ERROR',
      });
    }

    const profile = await this.prisma.artisanProfile.findUnique({
      where: { userId: artisanUserId },
      include: {
        user: { include: { roles: { include: { role: true } } } },
      },
    });
    if (!profile || profile.status === 'deleted') {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    if (profile.user.roles.some((r) => r.role.name === 'admin')) {
      throw new BadRequestException({
        message: 'Admin accounts cannot be deleted from the portal.',
        code: 'VALIDATION_ERROR',
      });
    }

    const activeProducts = await this.prisma.product.findMany({
      where: { providerId: artisanUserId, ...activeProductWhere },
      select: { id: true, name: true },
    });
    const productIds = activeProducts.map((p) => p.id);
    const now = new Date();
    const note = reason?.trim() || null;

    await this.prisma.$transaction(async (tx) => {
      if (productIds.length > 0) {
        await tx.wishlistItem.deleteMany({ where: { productId: { in: productIds } } });
        await tx.productReview.deleteMany({ where: { productId: { in: productIds } } });
        await tx.product.updateMany({
          where: { id: { in: productIds } },
          data: { deletedAt: now },
        });
      }

      await tx.artisanProfile.update({
        where: { userId: artisanUserId },
        data: {
          status: 'deleted',
          rejectionReason: note,
          featured: false,
          verified: false,
          rating: 0,
          reviewCount: 0,
        },
      });

      await tx.user.update({
        where: { id: artisanUserId },
        data: { status: 'suspended' },
      });

      await tx.adminAuditLog.create({
        data: {
          action: 'artisan_removed',
          adminUserId,
          targetType: 'artisan',
          targetId: artisanUserId,
          reason: note,
          metadata: {
            brandName: profile.brandName,
            businessName: profile.businessName,
            email: profile.user.email,
            productsSoftDeleted: productIds.length,
            productIds,
          },
        },
      });
    });

    for (const id of productIds) {
      this.cart.purgeProductFromAllCarts(id);
    }
  }

  async listProducts(
    page: number,
    pageSize: number,
    status?: string,
    extras?: {
      q?: string;
      category?: string;
      sort?: string;
      createdFrom?: string;
      createdTo?: string;
      audienceStatus?: string;
      revisionStatus?: string;
    },
  ) {
    const skip = (page - 1) * pageSize;
    const q = extras?.q?.trim() ?? '';
    const category = extras?.category?.trim() || undefined;
    const where: Record<string, unknown> = status
      ? { status, ...activeProductWhere }
      : { ...activeProductWhere };
    if (category) where.category = category;
    if (extras?.revisionStatus === 'pending') where.revisions = { some: { status: 'pending' } };
    if (extras?.revisionStatus === 'none') where.revisions = { none: { status: 'pending' } };
    if (extras?.audienceStatus === 'needs_review') {
      where.designedFor = { isEmpty: true };
      where.category = { in: [...AUDIENCE_REQUIRED_CATEGORIES] };
    } else if (extras?.audienceStatus === 'classified') {
      where.designedFor = { isEmpty: false };
    }
    const createdAt = createdAtRange(extras?.createdFrom, extras?.createdTo);
    if (createdAt) where.createdAt = createdAt;
    if (q.length >= 1) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { provider: { name: { contains: q, mode: 'insensitive' } } },
        {
          provider: {
            artisanProfile: { brandName: { contains: q, mode: 'insensitive' } },
          },
        },
        {
          provider: {
            artisanProfile: { businessName: { contains: q, mode: 'insensitive' } },
          },
        },
      ];
    }
    const sort = extras?.sort;
    const orderBy =
      sort === 'oldest'
        ? [{ createdAt: 'asc' as const }, { id: 'asc' as const }]
        : sort === 'name' || sort === 'name_asc'
          ? [{ name: 'asc' as const }, { id: 'asc' as const }]
          : [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
    const [totalItems, items] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        skip,
        take: pageSize,
        orderBy,
        include: {
          provider: {
            include: {
              artisanProfile: { select: { brandName: true, businessName: true } },
            },
          },
        },
      }),
    ]);

    return {
      data: items.map((p) => ({
        id: p.id,
        status: p.status,
        name: p.name,
        category: p.category,
        price: p.price,
        artisan: p.provider?.name ?? null,
        artisanName:
          p.provider?.artisanProfile?.brandName?.trim() ||
          p.provider?.artisanProfile?.businessName?.trim() ||
          p.provider?.name ||
          null,
        providerId: p.providerId,
        designedFor: p.designedFor,
        audienceClassificationStatus:
          p.designedFor.length > 0
            ? 'classified'
            : inferAudienceSuggestion(p).length > 0
              ? 'suggested'
              : requiresAudienceClassification(p.category)
                ? 'uncertain'
                : 'not_applicable',
        audienceSuggestion:
          p.designedFor.length > 0 ? [] : inferAudienceSuggestion(p),
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      })),
      pagination: {
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(totalItems / pageSize)),
        totalItems,
      },
    };
  }

  async getProduct(id: number) {
    const product = await this.prisma.product.findFirst({
      where: { id, ...activeProductWhere },
      include: {
        provider: { include: { artisanProfile: true } },
        variationTypes: { include: { options: true } },
        sizeProfiles: { include: { sizes: true, fitChoices: true } },
      },
    });
    if (!product) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }
    return {
      ...productToDto(product),
      audienceSuggestion:
        product.designedFor.length > 0 ? [] : inferAudienceSuggestion(product),
      audienceRequiresReview:
        product.designedFor.length === 0 &&
        requiresAudienceClassification(product.category),
    };
  }

  async updateProductAudience(
    id: number,
    designedForInput: string[],
    adminUserId: number,
  ) {
    const product = await this.prisma.product.findFirst({
      where: { id, ...activeProductWhere },
    });
    if (!product) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }
    const designedFor = normalizeProductAudiences(designedForInput);
    if (requiresAudienceClassification(product.category) && designedFor.length === 0) {
      throw new BadRequestException({
        message: 'Select at least one audience for this product',
        code: 'PRODUCT_AUDIENCE_REQUIRED',
      });
    }
    const updated = await this.prisma.product.update({
      where: { id },
      data: {
        designedFor,
        audienceClassificationStatus:
          designedFor.length > 0 ? 'classified' : 'unclassified',
        audienceClassifiedAt: designedFor.length > 0 ? new Date() : null,
        audienceClassifiedById:
          designedFor.length > 0 ? adminUserId : null,
      },
    });
    await this.prisma.adminAuditLog.create({
      data: {
        action: 'product_audience_classified',
        adminUserId,
        targetType: 'product',
        targetId: id,
        metadata: { designedFor },
      },
    });
    return productToDto(updated);
  }

  async updateProductSizing(
    id: number,
    designedForInput: string[],
    sizeProfiles: ProductSizeProfileInputDto[],
    adminUserId: number,
  ) {
    const product = await this.prisma.product.findFirst({
      where: { id, ...activeProductWhere },
    });
    if (!product) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }
    const designedFor = normalizeProductAudiences(designedForInput);
    if (requiresAudienceClassification(product.category) && designedFor.length === 0) {
      throw new BadRequestException({ message: 'Select at least one audience for this product', code: 'PRODUCT_AUDIENCE_REQUIRED' });
    }
    validateSizeProfiles(product.category, designedFor, sizeProfiles, true);
    await this.prisma.product.update({
      where: { id },
      data: {
        designedFor,
        audienceClassificationStatus: 'classified',
        audienceClassifiedAt: new Date(),
        audienceClassifiedById: adminUserId,
      },
    });
    await this.sizing.replaceForProduct(id, sizeProfiles);
    await this.prisma.adminAuditLog.create({
      data: {
        action: 'product_sizing_updated',
        adminUserId,
        targetType: 'product',
        targetId: id,
        metadata: { designedFor, profileCount: sizeProfiles.length },
      },
    });
    return this.getProduct(id);
  }

  async bulkUpdateProductAudience(
    items: Array<{ id: number; designedFor: string[] }>,
    adminUserId: number,
  ) {
    const results: unknown[] = [];
    for (const item of items) {
      results.push(
        await this.updateProductAudience(item.id, item.designedFor, adminUserId),
      );
    }
    return { updated: results.length, data: results };
  }

  async patchProductStatus(
    id: number,
    status: 'approved' | 'rejected' | 'draft',
    reason?: string,
  ) {
    if (!['approved', 'rejected', 'draft'].includes(status)) {
      throw new BadRequestException({ message: 'Invalid status', code: 'VALIDATION_ERROR' });
    }

    const existing = await this.prisma.product.findFirst({
      where: { id, ...activeProductWhere },
    });
    if (!existing) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const updated = await this.prisma.product.update({
      where: { id },
      data: { status, rejectionReason: reason ?? null },
    });

    return {
      id: updated.id,
      status: updated.status,
      rejectionReason: updated.rejectionReason,
      name: updated.name,
    };
  }

  async removeProduct(productId: number, adminUserId: number, reason?: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, ...activeProductWhere },
    });
    if (!product) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const artisanUserId = product.providerId;

    await this.prisma.$transaction([
      this.prisma.wishlistItem.deleteMany({ where: { productId } }),
      this.prisma.productReview.deleteMany({ where: { productId } }),
      this.prisma.product.update({
        where: { id: productId },
        data: { deletedAt: new Date() },
      }),
      this.prisma.adminAuditLog.create({
        data: {
          action: 'product_removed',
          adminUserId,
          targetType: 'product',
          targetId: productId,
          reason: reason?.trim() || null,
          metadata: {
            productName: product.name,
            providerId: product.providerId,
          },
        },
      }),
    ]);

    this.cart.purgeProductFromAllCarts(productId);

    if (artisanUserId) {
      await this.notifications.notifyProductRemovedByAdmin({
        artisanUserId,
        productId,
        productName: product.name,
        reason,
      });
      await this.refreshArtisanRating(artisanUserId);
    }
  }

  private async refreshArtisanRating(artisanId: number) {
    const products = await this.prisma.product.findMany({
      where: { providerId: artisanId, ...activeProductWhere },
      select: { id: true },
    });
    const productIds = products.map((p) => p.id);
    if (productIds.length === 0) {
      await this.prisma.artisanProfile.update({
        where: { userId: artisanId },
        data: { rating: 0, reviewCount: 0 },
      });
      return;
    }

    const agg = await this.prisma.productReview.aggregate({
      where: { productId: { in: productIds }, status: 'approved', ...genuineProductReviewScope },
      _avg: { rating: true },
      _count: { id: true },
    });

    await this.prisma.artisanProfile.update({
      where: { userId: artisanId },
      data: {
        rating: agg._avg.rating ?? 0,
        reviewCount: agg._count.id,
      },
    });
  }

  async listUsers(page: number, pageSize: number, role?: string, status?: string, search?: string) {
    const skip = (page - 1) * pageSize;

    const where: Prisma.UserWhereInput = {};
    if (role) {
      where.roles = { some: { role: { name: role } } };
    }
    if (status === 'suspended') {
      where.status = 'suspended';
    }
    const term = search?.trim();
    if (term) {
      const numericId = /^\d+$/.test(term) ? Number(term) : undefined;
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { email: { contains: term, mode: 'insensitive' } },
        ...(numericId !== undefined ? [{ id: numericId }] : []),
      ];
    }

    const [totalItems, items] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { roles: { include: { role: true } }, artisanProfile: true },
      }),
    ]);

    return {
      data: items.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        roles: u.roles.map((r) => r.role.name),
        adminCapabilities: u.adminCapabilities,
        artisanStatus: u.artisanProfile?.status ?? null,
        status: u.status ?? 'active',
        createdAt: u.createdAt.toISOString(),
      })),
      pagination: {
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(totalItems / pageSize)),
        totalItems,
      },
    };
  }

  async getUser(id: number) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        roles: { include: { role: true } },
        artisanProfile: true,
        addresses: true,
      },
    });
    if (!user) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }
    const { passwordHash: _, roles, artisanProfile, addresses, ...rest } = user;

    return {
      ...rest,
      createdAt: rest.createdAt.toISOString(),
      updatedAt: rest.updatedAt.toISOString(),
      roles: roles.map((r) => r.role.name),
      adminCapabilities: rest.adminCapabilities,
      artisanProfile: artisanProfile
        ? {
            userId: artisanProfile.userId,
            brandName: artisanProfile.brandName,
            businessName: artisanProfile.businessName,
            status: artisanProfile.status,
            category: artisanProfile.category,
            city: artisanProfile.city,
            state: artisanProfile.state,
            about: artisanProfile.about,
          }
        : null,
      customerProfile: addresses.length > 0 ? { addresses } : null,
    };
  }

  private async assertFinanceStaffManager(actorId: number) {
    const rawIds = this.config.get<string>('MAIN_ADMIN_USER_IDS') ?? '';
    const configured = new Set(rawIds.split(',').map((v) => Number(v.trim())).filter((v) => Number.isFinite(v) && v > 0));
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { adminCapabilities: true } });
    if (!configured.has(actorId) && !(actor?.adminCapabilities ?? []).includes('finance_staff_manage')) {
      throw new ForbiddenException({ message: 'Main Admin authorization is required to manage Finance staff', code: 'FINANCE_STAFF_MANAGE_REQUIRED' });
    }
  }

  async createFinanceStaff(actorId: number, body: { name: string; email: string; temporaryPassword: string; capabilities: string[] }) {
    await this.assertFinanceStaffManager(actorId);
    const allowed = new Set(['finance_queue_view', 'payout_amount_approve', 'payout_transfer_record', 'payout_transfer_verify']);
    const capabilities = [...new Set((body.capabilities ?? []).map(String).map((v) => v.trim()).filter((v) => allowed.has(v)))];
    if (!body.name?.trim() || !body.email?.trim() || !body.temporaryPassword?.trim() || capabilities.length === 0) {
      throw new BadRequestException({ message: 'Name, email, temporary password and at least one Finance capability are required', code: 'VALIDATION_ERROR' });
    }
    const created = await this.createUser({ name: body.name, email: body.email, role: 'admin', temporaryPassword: body.temporaryPassword });
    await this.prisma.user.update({ where: { id: created.id }, data: { adminCapabilities: capabilities } });
    await this.prisma.adminAuditLog.create({
      data: {
        action: 'finance_staff_created',
        adminUserId: actorId,
        targetType: 'user',
        targetId: created.id,
        metadata: { capabilities },
      },
    });
    return { ...(await this.getUser(created.id)), temporaryPassword: body.temporaryPassword };
  }

  async updateFinanceStaff(actorId: number, id: number, body: { capabilities?: string[]; status?: 'active' | 'suspended' }) {
    await this.assertFinanceStaffManager(actorId);
    const user = await this.prisma.user.findUnique({ where: { id }, include: { roles: { include: { role: true } } } });
    if (!user || !user.roles.some((r) => r.role.name === 'admin')) throw new NotFoundException({ message: 'Finance staff account not found', code: 'RESOURCE_NOT_FOUND' });
    const data: { adminCapabilities?: string[]; status?: string } = {};
    if (body.capabilities) {
      const allowed = new Set(['finance_queue_view', 'payout_amount_approve', 'payout_transfer_record', 'payout_transfer_verify']);
      data.adminCapabilities = [...new Set(body.capabilities.map(String).filter((v) => allowed.has(v)))];
    }
    if (body.status) data.status = body.status;
    await this.prisma.user.update({ where: { id }, data });
    await this.prisma.adminAuditLog.create({
      data: {
        action: 'finance_staff_updated',
        adminUserId: actorId,
        targetType: 'user',
        targetId: id,
        metadata: {
          ...(body.capabilities ? { capabilities: data.adminCapabilities } : {}),
          ...(body.status ? { status: body.status } : {}),
        },
      },
    });
    return this.getUser(id);
  }

  async patchUser(
    id: number,
    body: {
      name?: string;
      email?: string;
      phone?: string;
      businessName?: string;
      category?: string;
      city?: string;
      state?: string;
      about?: string;
      /** Finance/payout capabilities for admin users (Batch 1B). */
      adminCapabilities?: string[];
    },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { artisanProfile: true },
    });
    if (!user) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const userData: Record<string, string | null | string[]> = {};
    if (body.name !== undefined) userData.name = body.name.trim();
    if (body.phone !== undefined) userData.phone = body.phone.trim() || null;
    if (body.email !== undefined) {
      const email = body.email.toLowerCase().trim();
      if (email !== user.email) {
        const taken = await this.prisma.user.findUnique({ where: { email } });
        if (taken && taken.id !== id) {
          throw new BadRequestException({
            message: 'Email is already in use.',
            code: 'VALIDATION_ERROR',
          });
        }
        userData.email = email;
      }
    }
    if (body.adminCapabilities !== undefined) {
      if (!Array.isArray(body.adminCapabilities)) {
        throw new BadRequestException({
          message: 'adminCapabilities must be an array of strings',
          code: 'VALIDATION_ERROR',
        });
      }
      userData.adminCapabilities = body.adminCapabilities.map((c) => String(c).trim()).filter(Boolean);
    }

    if (Object.keys(userData).length > 0) {
      await this.prisma.user.update({ where: { id }, data: userData });
    }

    const artisanData: Record<string, string | null> = {};
    if (body.businessName !== undefined) {
      artisanData.businessName = body.businessName.trim() || null;
      artisanData.brandName = body.businessName.trim() || null;
    }
    if (body.category !== undefined) artisanData.category = body.category.trim() || null;
    if (body.city !== undefined) artisanData.city = body.city.trim() || null;
    if (body.state !== undefined) artisanData.state = body.state.trim() || null;
    if (body.about !== undefined) artisanData.about = body.about.trim() || null;

    if (Object.keys(artisanData).length > 0) {
      if (!user.artisanProfile) {
        throw new BadRequestException({
          message: 'User has no artisan profile',
          code: 'VALIDATION_ERROR',
        });
      }
      await this.prisma.artisanProfile.update({
        where: { userId: id },
        data: artisanData,
      });
    }

    return this.getUser(id);
  }

  async createUser(body: {
    name: string;
    email: string;
    phone?: string;
    role: 'customer' | 'artisan' | 'admin';
    temporaryPassword: string;
    businessName?: string;
    category?: string;
  }) {
    const email = body.email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new BadRequestException({
        message: 'Email already in use',
        code: 'VALIDATION_ERROR',
      });
    }

    if (body.role === 'artisan' && !body.businessName?.trim()) {
      throw new BadRequestException({
        message: 'businessName is required for artisan role',
        code: 'VALIDATION_ERROR',
      });
    }

    const passwordHash = await bcrypt.hash(body.temporaryPassword, 12);
    const user = await this.prisma.user.create({
      data: {
        name: body.name.trim(),
        email,
        phone: body.phone?.trim() || null,
        passwordHash,
        status: 'active',
      },
    });

    await this.prisma.role.upsert({
      where: { name: body.role },
      update: {},
      create: { name: body.role },
    });
    const roleRow = await this.prisma.role.findUnique({
      where: { name: body.role },
    });
    if (roleRow) {
      await this.prisma.userRole.create({
        data: { userId: user.id, roleId: roleRow.id },
      });
    }

    if (body.role === 'artisan') {
      await this.prisma.artisanProfile.create({
        data: {
          userId: user.id,
          brandName: body.businessName!.trim(),
          businessName: body.businessName!.trim(),
          category: body.category?.trim() || null,
          status: 'pending',
        },
      });
    }

    const { passwordHash: _, ...safe } = user;
    return {
      ...safe,
      createdAt: safe.createdAt.toISOString(),
      updatedAt: safe.updatedAt.toISOString(),
      roles: [body.role],
    };
  }

  async resetUserPassword(id: number) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    let temporaryPassword = '';
    const bytes = randomBytes(10);
    for (let i = 0; i < 10; i++) {
      temporaryPassword += chars[bytes[i] % chars.length];
    }

    const passwordHash = await bcrypt.hash(temporaryPassword, 12);
    await this.prisma.user.update({
      where: { id },
      data: { passwordHash },
    });

    return { temporaryPassword };
  }

  async patchUserStatus(id: number, status: 'active' | 'suspended') {
    if (!['active', 'suspended'].includes(status)) {
      throw new BadRequestException({ message: 'Invalid status', code: 'VALIDATION_ERROR' });
    }

    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: { status },
      include: { roles: { include: { role: true } } },
    });

    return {
      id: updated.id,
      status: updated.status,
      name: updated.name,
      email: updated.email,
      roles: updated.roles.map((r) => r.role.name),
    };
  }

  async deleteUser(id: number, adminId: number) {
    if (id === adminId) {
      throw new BadRequestException({
        message: 'Admin accounts cannot be deleted from the portal.',
        code: 'VALIDATION_ERROR',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { roles: { include: { role: true } } },
    });
    if (!user) {
      throw new NotFoundException({ message: 'Not found', code: 'RESOURCE_NOT_FOUND' });
    }

    const isAdmin = user.roles.some((r) => r.role.name === 'admin');
    if (isAdmin) {
      throw new BadRequestException({
        message: 'Admin accounts cannot be deleted from the portal.',
        code: 'VALIDATION_ERROR',
      });
    }

    await this.prisma.user.delete({ where: { id } });
    return { success: true };
  }

  /** Recent artisan reviews for admin dashboard / reviews feed (no separate moderation status on ArtisanReview). */
  async listRecentReviews(page = 1, pageSize = 20) {
    const take = Math.max(1, Math.min(100, pageSize));
    const skip = (Math.max(1, page) - 1) * take;
    const [items, totalItems] = await Promise.all([
      this.prisma.artisanReview.findMany({
        include: {
          customer: { select: { id: true, name: true, email: true } },
          artisan: {
            select: {
              userId: true,
              brandName: true,
              businessName: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.artisanReview.count(),
    ]);

    return {
      data: items.map((r) => ({
        id: r.id,
        artisanId: r.artisanId,
        artisanName:
          r.artisan.brandName || r.artisan.businessName || `Artisan #${r.artisanId}`,
        customerId: r.customerId,
        customerName: r.customer.name,
        rating: r.rating,
        comment: r.comment ?? '',
        status: 'published',
        createdAt: r.createdAt.toISOString(),
        href: `/admin/artisans/${r.artisanId}`,
      })),
      pagination: {
        page: Math.max(1, page),
        pageSize: take,
        totalPages: Math.max(1, Math.ceil(totalItems / take)),
        totalItems,
      },
    };
  }

  async productPerformance(query: { page?: number; pageSize?: number; artisanId?: number; category?: string; status?: string; sort?: string }) {
    const page = Math.max(1, Number(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20)));
    const where: any = { ...activeProductWhere };
    if (query.artisanId) where.providerId = query.artisanId;
    if (query.category) where.category = query.category;
    if (query.status) where.status = query.status;
    const [rows, total] = await Promise.all([
      this.prisma.product.findMany({ where, orderBy: query.sort === 'oldest' ? { createdAt: 'asc' } : { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, select: { id: true, name: true, category: true, status: true, createdAt: true, updatedAt: true, price: true, stockCount: true, providerId: true, reviewSchedule: true, _count: { select: { reviews: true } } } }),
      this.prisma.product.count({ where }),
    ]);
    const ids = rows.map((row) => row.id);
    const orders = ids.length ? await this.prisma.order.groupBy({ by: ['productId', 'status'], where: { productId: { in: ids }, isTestOrder: false }, _count: { _all: true }, _sum: { price: true } }) : [];
    const metrics = new Map<number, { totalOrders: number; completedOrders: number; cancelledOrders: number; revenue: number }>();
    for (const order of orders) { const m = metrics.get(order.productId) ?? { totalOrders: 0, completedOrders: 0, cancelledOrders: 0, revenue: 0 }; m.totalOrders += order._count._all; if (['completed', 'delivered', 'customer_accepted'].includes(order.status)) { m.completedOrders += order._count._all; m.revenue += order._sum.price ?? 0; } if (['cancelled', 'rejected'].includes(order.status)) m.cancelledOrders += order._count._all; metrics.set(order.productId, m); }
    return { data: rows.map((row) => ({ ...row, metrics: metrics.get(row.id) ?? { totalOrders: 0, completedOrders: 0, cancelledOrders: 0, revenue: 0 }, reviewSchedule: row.reviewSchedule ?? null })), pagination: { page, pageSize, totalItems: total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } };
  }

  async artisanMetricVisibility() { return this.prisma.artisanMetricVisibility.findMany({ orderBy: { metric: 'asc' } }); }

  async updateArtisanMetricVisibility(values: Record<string, boolean>) {
    const allowed = new Set(['views', 'uniqueViews', 'orders', 'completedOrders', 'cancelledOrders', 'conversionRate', 'lastOrderAt', 'averageRating', 'reviewCount', 'revenue', 'disputes', 'availability', 'nextReviewAt']);
    const entries = Object.entries(values ?? {});
    const unknown = entries.filter(([metric]) => !allowed.has(metric)).map(([metric]) => metric);
    if (unknown.length) throw new BadRequestException({ message: `Unknown artisan metric: ${unknown.join(', ')}`, code: 'VALIDATION_ERROR' });
    const invalid = entries.filter(([, enabled]) => typeof enabled !== 'boolean');
    if (invalid.length) throw new BadRequestException({ message: 'Metric visibility values must be boolean', code: 'VALIDATION_ERROR' });
    return this.prisma.$transaction(entries.map(([metric, enabled]) => this.prisma.artisanMetricVisibility.upsert({ where: { metric }, create: { metric, enabled }, update: { enabled } })));
  }

  async listProductRevisions(productId?: number) {
    return this.prisma.productRevision.findMany({
      where: productId ? { productId } : { status: 'pending' },
      include: { product: { include: { variationTypes: { include: { options: true } }, sizeProfiles: { include: { sizes: true, fitChoices: true } } } } },
      orderBy: { submittedAt: 'desc' },
    });
  }

  async decideProductRevision(revisionId: number, adminId: number, approved: boolean, reason?: string) {
    const revision = await this.prisma.productRevision.findUnique({ where: { id: revisionId }, include: { product: true } });
    if (!revision || revision.status !== 'pending') throw new NotFoundException('Pending revision not found');
    if (!approved && !reason?.trim()) throw new BadRequestException({ message: 'A rejection reason is required', code: 'REVISION_REASON_REQUIRED' });
    if (!approved) {
      const rejected = await this.prisma.productRevision.update({ where: { id: revisionId }, data: { status: 'rejected', reviewedAt: new Date(), reviewerId: adminId, rejectionReason: reason!.trim() } });
      await this.notifications.create({ userId: revision.artisanId, type: 'system', title: 'Product update not approved', body: `Your recent changes to ${revision.product.name} were not approved. Reason: ${reason!.trim()}`, link: `/artisan/dashboard?tab=products&productId=${revision.productId}`, idempotencyKey: `product-revision:${revisionId}:rejected` });
      return rejected;
    }
    const proposed = revision.proposedData as Record<string, unknown>;
    if (revision.product.version !== revision.baseVersion) throw new BadRequestException({ message: 'This revision is stale and must be resubmitted', code: 'STALE_PRODUCT_REVISION' });
    const result = await this.prisma.$transaction(async (tx) => {
      const allowed = ['name', 'description', 'category', 'productType', 'fulfillmentType', 'designedFor', 'price', 'priceMin', 'priceMax', 'originalPrice', 'currency', 'images', 'materials', 'tags', 'stockCount', 'estimatedDelivery', 'estimatedDeliveryDays', 'metaTitle', 'metaDescription'];
      const data: any = {};
      for (const key of allowed) if (proposed[key] !== undefined) data[key === 'priceMin' ? 'price' : key === 'priceMax' ? 'originalPrice' : key] = proposed[key];
      const product = await tx.product.update({ where: { id: revision.productId }, data: { ...data, status: 'approved', rejectionReason: null, version: { increment: 1 } } });
      if (Array.isArray(proposed.variationTypes)) {
        await tx.productVariationType.deleteMany({ where: { productId: revision.productId } });
        for (const type of proposed.variationTypes as any[]) {
          await tx.productVariationType.create({ data: { productId: revision.productId, typeName: String(type.typeName), isEnabled: type.isEnabled !== false, isRequired: !!type.isRequired, options: { create: (type.options ?? []).map((option: any, index: number) => ({ label: String(option.label), value: String(option.value), colorHex: option.colorHex ?? null, priceOverride: option.priceOverride ?? null, stockCount: option.stockCount ?? null, isAvailable: option.isAvailable !== false, position: option.position ?? index })) } } });
        }
      }
      if (Array.isArray(proposed.sizeProfiles)) {
        await tx.productSizeProfile.deleteMany({ where: { productId: revision.productId } });
        for (const profile of proposed.sizeProfiles as any[]) {
          await tx.productSizeProfile.create({ data: { productId: revision.productId, audience: String(profile.audience), productType: String(profile.productType), sizingSystem: String(profile.sizingSystem), unit: String(profile.unit), measurementDefinitions: profile.measurementDefinitions as any, isMadeToMeasure: profile.isMadeToMeasure === true, instructions: profile.instructions ?? null, illustrationUrl: profile.illustrationUrl ?? null, sizes: { create: (profile.sizes ?? []).map((size: any, index: number) => ({ label: String(size.label), measurements: size.measurements as any, position: size.position ?? index })) }, fitChoices: { create: (profile.fitChoices ?? []).map((fit: any, index: number) => ({ label: String(fit.label), description: String(fit.description), illustrationUrl: fit.illustrationUrl ?? null, position: fit.position ?? index })) } } });
        }
      }
      await tx.productRevision.update({ where: { id: revisionId }, data: { status: 'approved', reviewedAt: new Date(), reviewerId: adminId } });
      return product;
    });
    await this.notifications.create({ userId: revision.artisanId, type: 'system', title: 'Product update approved', body: `Your changes to ${revision.product.name} were approved and are now live.`, link: `/artisan/dashboard?tab=products&productId=${revision.productId}`, idempotencyKey: `product-revision:${revisionId}:approved` });
    return result;
  }

  listOrders(query: Record<string, unknown>) {
    return this.orders.adminList(query);
  }

  getOrder(id: number) {
    return this.orders.adminGetById(id);
  }

  patchOrder(id: number, body: Record<string, unknown>) {
    return this.orders.adminPatch(id, body);
  }
}
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseCreatedInstant(value: string | undefined): { date?: Date; dateOnly: boolean } {
  const raw = value?.trim() ?? '';
  if (!raw) return { dateOnly: false };
  const dateOnly = DATE_ONLY.test(raw);
  const date = dateOnly ? new Date(`${raw}T00:00:00.000Z`) : new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException({
      message: 'Invalid created date',
      code: 'VALIDATION_ERROR',
    });
  }
  return { date, dateOnly };
}

function endOfUtcDay(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 23, 59, 59, 999));
}

/** Inclusive createdAt window. A single YYYY-MM-DD is that UTC day. Reversed bounds are swapped. */
function createdAtRange(createdFrom?: string, createdTo?: string) {
  let from = parseCreatedInstant(createdFrom);
  let to = parseCreatedInstant(createdTo);
  if (from.date && !to.date && from.dateOnly) to = { ...from };
  if (to.date && !from.date && to.dateOnly) from = { date: to.date, dateOnly: true };
  if (from.date && to.date && from.date.getTime() > to.date.getTime()) {
    const swap = from;
    from = to;
    to = swap;
  }
  const start = from.date;
  const end = to.date && to.dateOnly ? endOfUtcDay(to.date) : to.date;
  if (!start && !end) return undefined;
  return {
    ...(start ? { gte: start } : {}),
    ...(end ? { lte: end } : {}),
  };
}
