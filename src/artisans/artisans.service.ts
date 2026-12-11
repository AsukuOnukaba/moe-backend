import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { activeProductWhere, publicProductWhere } from '../common/active-product';
import { PrismaService } from '../database/prisma.service';
import type { AccessTokenPayload } from '../auth/types/jwt-payload';
import { UpdateArtisanProfileDto } from './dto/update-artisan-profile.dto';
import { CreateArtisanProductDto } from './dto/create-artisan-product.dto';
import { UpdateArtisanProductDto } from './dto/update-artisan-product.dto';
import { ProductVariationsService } from './product-variations.service';
import { ProductSizingService, validateSizeProfiles } from './product-sizing.service';
import { productToDto } from '../common/product-mapper';
import { normalizeProductCategory } from '../common/product-categories';
import { mergeServiceCategoryNames, SERVICE_CATEGORIES } from '../common/service-categories';
import { toStringList } from '../common/string-list';
import { KeywordsService } from '../keywords/keywords.service';
import { ARTISAN_ORDER_VIEWS } from '../orders/artisan-order-views';
import { NotificationsService } from '../notifications/notifications.service';
import {
  normalizeProductAudiences,
  requiresAudienceClassification,
} from '../products/product-audience';

function asArrayFromComma(value: string | string[] | null | undefined): string[] {
  return toStringList(value);
}

const comparableProductValue = (value: unknown): unknown => {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) return value.map(comparableProductValue);
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !['id', 'productId', 'createdAt', 'updatedAt', 'position'].includes(key))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, comparableProductValue(item)]),
    );
  }
  return value;
};

const comparableImageValue = (value: unknown): unknown => {
  if (!Array.isArray(value)) return comparableProductValue(value);
  return value.map((item) => {
    const source = typeof item === 'string' ? item : (item as { url?: string } | null)?.url;
    if (!source) return comparableProductValue(item);
    try {
      const url = new URL(source);
      let path = url.pathname.replace(/\/+$/, '').toLowerCase();
      const upload = path.indexOf('/upload/');
      if (upload >= 0) {
        const parts = path.slice(upload + '/upload/'.length).split('/');
        if (parts[0] && /^v\d+$/.test(parts[0])) parts.shift();
        if (parts[0] && !parts[0].includes('.') && (parts[0].includes('_') || /^(c[filrt]|w_|h_|q_|f_)/.test(parts[0]))) parts.shift();
        path = parts.join('/');
      }
      return path;
    } catch {
      return source.trim().toLowerCase().split(/[?#]/, 1)[0].replace(/\/+$/, '');
    }
  }).sort();
};

export const productValuesEqual = (left: unknown, right: unknown, images = false) =>
  JSON.stringify(images ? comparableImageValue(left) : comparableProductValue(left)) ===
  JSON.stringify(images ? comparableImageValue(right) : comparableProductValue(right));

@Injectable()
export class ArtisansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly keywords: KeywordsService,
    private readonly variations: ProductVariationsService,
    private readonly sizing: ProductSizingService,
    private readonly notifications: NotificationsService,
  ) {}

  private requireArtisan(user: AccessTokenPayload) {
    if (!user || user.role !== 'artisan') {
      throw new ForbiddenException({
        message: 'Forbidden',
        code: 'RESOURCE_NOT_FOUND',
      });
    }
    return user.sub;
  }

  async getMe(user: AccessTokenPayload) {
    const userId = this.requireArtisan(user);
    const artisanProfile = await this.prisma.artisanProfile.findUnique({
      where: { userId },
    });
    if (!artisanProfile)
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });

    const u = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!u)
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });

    return {
      id: artisanProfile.userId,
      providerId: artisanProfile.userId,
      brandName: artisanProfile.brandName ?? u.name,
      businessName: artisanProfile.businessName ?? null,
      firstName: artisanProfile.firstName,
      lastName: artisanProfile.lastName,
      about: artisanProfile.about ?? null,
      description: artisanProfile.description ?? null,
      city: artisanProfile.city ?? null,
      state: artisanProfile.state ?? null,
      country: artisanProfile.country ?? null,
      address: artisanProfile.address ?? null,
      phone: u.phone ?? null,
      email: u.email,
      rating: artisanProfile.rating ?? 0,
      reviewCount: artisanProfile.reviewCount ?? 0,
      verified: artisanProfile.verified ?? false,
      featured: artisanProfile.featured ?? false,
      estimatedDeliveryDays: artisanProfile.estimatedDeliveryDays ?? 7,
      heroImage: artisanProfile.heroImage ?? null,
      storeImageUrl: artisanProfile.storeImageUrl ?? null,
      coverImageUrl: artisanProfile.coverImageUrl ?? null,
      customOrdersEnabled: artisanProfile.customOrdersEnabled ?? false,
      isCustomOrderEligible: artisanProfile.isCustomOrderEligible ?? artisanProfile.customOrdersEnabled ?? false,
      rushOrderEnabled: artisanProfile.rushOrderEnabled ?? false,
      rushOrderSurchargePercent: artisanProfile.rushOrderSurchargePercent ?? 25,
      websiteUrl: artisanProfile.websiteUrl ?? null,
      instagramUrl: artisanProfile.instagramUrl ?? null,
      facebookUrl: artisanProfile.facebookUrl ?? null,
      xUrl: artisanProfile.xUrl ?? null,
      linkedinUrl: artisanProfile.linkedinUrl ?? null,
      status: artisanProfile.status ?? 'pending',
      category: artisanProfile.category ?? null,
      styleTags: asArrayFromComma(artisanProfile.styleTags),
      serviceCategories: asArrayFromComma(artisanProfile.serviceCategories),
      pendingOrderCount: await this.prisma.order.count({
        where: {
          providerId: userId,
          status: { in: [...ARTISAN_ORDER_VIEWS.pending] },
        },
      }),
    };
  }

  async performance(user: AccessTokenPayload) {
    const artisanId = this.requireArtisan(user);
    const [profile, products, orders, reviews, visibility] = await Promise.all([
      this.prisma.artisanProfile.findUnique({ where: { userId: artisanId }, select: { createdAt: true, rating: true, reviewCount: true } }),
      this.prisma.product.findMany({ where: { providerId: artisanId, ...activeProductWhere }, select: { id: true, status: true } }),
      this.prisma.order.groupBy({ by: ['status'], where: { providerId: artisanId, isTestOrder: false }, _count: { _all: true } }),
      this.prisma.artisanReview.count({ where: { artisanId } }),
      this.prisma.artisanMetricVisibility.findMany(),
    ]);
    const metrics: Record<string, unknown> = { dateOnboarded: profile?.createdAt ?? null, totalProducts: products.length, approvedProducts: products.filter((p) => p.status === 'approved').length, pendingProducts: products.filter((p) => p.status === 'pending').length, customerReviewCount: reviews, averageRating: profile?.rating ?? 0, orders: orders.reduce((sum, row) => sum + row._count._all, 0) };
    const enabled = new Set(visibility.filter((v) => v.enabled).map((v) => v.metric));
    return Object.fromEntries(Object.entries(metrics).filter(([key]) => enabled.has(key)));
  }

  async patchMe(user: AccessTokenPayload, dto: UpdateArtisanProfileDto) {
    const userId = this.requireArtisan(user);
    const upserted = await this.prisma.artisanProfile.upsert({
      where: { userId },
      create: {
        userId,
        brandName: dto.brandName ?? undefined,
        businessName: dto.businessName ?? undefined,
        description: dto.description ?? undefined,
        heroImage: dto.heroImage ?? null,
        storeImageUrl: dto.storeImageUrl ?? null,
        country: dto.country ?? undefined,
        address: dto.address ?? undefined,
        websiteUrl: dto.websiteUrl ?? undefined,
        instagramUrl: dto.instagramUrl ?? undefined,
        facebookUrl: dto.facebookUrl ?? undefined,
        xUrl: dto.xUrl ?? undefined,
        linkedinUrl: dto.linkedinUrl ?? undefined,
        ...(dto.serviceCategories !== undefined
          ? { serviceCategories: toStringList(dto.serviceCategories) }
          : {}),
      },
      update: {
        ...(dto.brandName !== undefined ? { brandName: dto.brandName } : {}),
        ...(dto.businessName !== undefined
          ? { businessName: dto.businessName }
          : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.about !== undefined ? { about: dto.about } : {}),
        ...(dto.country !== undefined ? { country: dto.country } : {}),
        ...(dto.address !== undefined ? { address: dto.address } : {}),
        ...(dto.city !== undefined ? { city: dto.city } : {}),
        ...(dto.state !== undefined ? { state: dto.state } : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.styleTags !== undefined ? { styleTags: dto.styleTags } : {}),
        ...(dto.serviceCategories !== undefined
          ? { serviceCategories: toStringList(dto.serviceCategories) }
          : {}),
        ...(dto.heroImage !== undefined ? { heroImage: dto.heroImage } : {}),
        ...(dto.storeImageUrl !== undefined
          ? { storeImageUrl: dto.storeImageUrl }
          : {}),
        ...(dto.coverImageUrl !== undefined
          ? { coverImageUrl: dto.coverImageUrl }
          : {}),
        ...(dto.images !== undefined && dto.images !== null
          ? { images: dto.images }
          : {}),
        ...(dto.websiteUrl !== undefined ? { websiteUrl: dto.websiteUrl } : {}),
        ...(dto.instagramUrl !== undefined ? { instagramUrl: dto.instagramUrl } : {}),
        ...(dto.facebookUrl !== undefined ? { facebookUrl: dto.facebookUrl } : {}),
        ...(dto.xUrl !== undefined ? { xUrl: dto.xUrl } : {}),
        ...(dto.linkedinUrl !== undefined ? { linkedinUrl: dto.linkedinUrl } : {}),
        ...(dto.customOrdersEnabled !== undefined
          ? { customOrdersEnabled: dto.customOrdersEnabled }
          : {}),
        ...(dto.rushOrderEnabled !== undefined
          ? { rushOrderEnabled: dto.rushOrderEnabled }
          : {}),
        ...(dto.rushOrderSurchargePercent !== undefined
          ? { rushOrderSurchargePercent: dto.rushOrderSurchargePercent }
          : {}),
        ...(dto.verified !== undefined ? { verified: dto.verified } : {}),
        ...(dto.featured !== undefined ? { featured: dto.featured } : {}),
        ...(dto.estimatedDeliveryDays !== undefined
          ? { estimatedDeliveryDays: dto.estimatedDeliveryDays }
          : {}),
        ...(dto.metaTitle !== undefined ? { metaTitle: dto.metaTitle } : {}),
        ...(dto.metaDescription !== undefined
          ? { metaDescription: dto.metaDescription }
          : {}),
      },
    });

    await this.keywords.reindexArtisanKeywords(userId, dto.keywords);

    // return same shape as getMe
    const u = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!u)
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });

    return {
      id: upserted.userId,
      brandName: upserted.brandName ?? u.name,
      firstName: upserted.firstName,
      lastName: upserted.lastName,
      about: upserted.about ?? null,
      city: upserted.city ?? null,
      state: upserted.state ?? null,
      phone: u.phone ?? null,
      email: u.email,
      rating: upserted.rating ?? 0,
      reviewCount: upserted.reviewCount ?? 0,
      verified: upserted.verified ?? false,
      featured: upserted.featured ?? false,
      estimatedDeliveryDays: upserted.estimatedDeliveryDays ?? 7,
      heroImage: upserted.heroImage ?? null,
      storeImageUrl: upserted.storeImageUrl ?? null,
      coverImageUrl: upserted.coverImageUrl ?? null,
      customOrdersEnabled: upserted.customOrdersEnabled ?? false,
      isCustomOrderEligible: upserted.isCustomOrderEligible ?? upserted.customOrdersEnabled ?? false,
      rushOrderEnabled: upserted.rushOrderEnabled ?? false,
      rushOrderSurchargePercent: upserted.rushOrderSurchargePercent ?? 25,
      websiteUrl: upserted.websiteUrl ?? null,
      instagramUrl: upserted.instagramUrl ?? null,
      facebookUrl: upserted.facebookUrl ?? null,
      xUrl: upserted.xUrl ?? null,
      linkedinUrl: upserted.linkedinUrl ?? null,
      status: upserted.status ?? 'pending',
      category: upserted.category ?? null,
      styleTags: asArrayFromComma(upserted.styleTags),
      serviceCategories: asArrayFromComma(upserted.serviceCategories),
    };
  }

  async listProducts(user: AccessTokenPayload, page: number, pageSize: number) {
    const userId = this.requireArtisan(user);

    const safePage = Math.max(1, page);
    const safePageSize = Math.max(1, Math.min(100, pageSize));

    const totalItems = await this.prisma.product.count({
      where: { providerId: userId, ...activeProductWhere },
    });
    const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));

    const items = await this.prisma.product.findMany({
      where: { providerId: userId, ...activeProductWhere },
      orderBy: { updatedAt: 'desc' },
      skip: (safePage - 1) * safePageSize,
      take: safePageSize,
      include: {
        variationTypes: { include: { options: true } },
        sizeProfiles: { include: { sizes: true, fitChoices: true } },
      },
    });

    const pending = await this.prisma.productRevision.findMany({
      where: { productId: { in: items.map((item) => item.id) }, status: 'pending' },
      select: { productId: true, status: true, submittedAt: true, changedFields: true },
    });
    const pendingByProduct = new Map(pending.map((revision) => [revision.productId, revision]));

    return {
      data: items.map((p) => ({
        ...productToDto(p),
        revisionStatus: pendingByProduct.get(p.id)?.status ?? null,
        revisionSubmittedAt: pendingByProduct.get(p.id)?.submittedAt?.toISOString() ?? null,
        changedFields: pendingByProduct.get(p.id)?.changedFields ?? [],
      })),
      pagination: {
        page: safePage,
        pageSize: safePageSize,
        totalPages,
        totalItems,
      },
    };
  }

  async createProduct(user: AccessTokenPayload, dto: CreateArtisanProductDto) {
    const userId = this.requireArtisan(user);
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
        providerId: userId,
        name: dto.name,
        description: dto.description ?? null,
        price: dto.priceMin ?? dto.price ?? 0,
        originalPrice: dto.priceMax ?? dto.originalPrice ?? null,
        currency: dto.currency ?? 'NGN',
        images: dto.images ?? [],
        category,
        productType: dto.productType?.trim() || null,
        fulfillmentType: dto.fulfillmentType ?? null,
        designedFor,
        audienceClassificationStatus:
          designedFor.length > 0 ? 'classified' : 'unclassified',
        audienceClassifiedAt: designedFor.length > 0 ? new Date() : null,
        audienceClassifiedById: designedFor.length > 0 ? userId : null,
        materials: dto.materials ?? null,
        tags: dto.tags ?? null,
        featured: dto.featured ?? false,
        isBestSeller: dto.isBestSeller ?? false,
        isTrending: dto.isTrending ?? false,
        isNewArrival: dto.isNewArrival ?? false,
        discountPercent: dto.discountPercent ?? null,
        estimatedDelivery: dto.estimatedDelivery ?? null,
        estimatedDeliveryDays: dto.estimatedDeliveryDays ?? 7,
        metaTitle: dto.metaTitle ?? null,
        metaDescription: dto.metaDescription ?? null,
        stockCount: dto.stockCount ?? null,
        status: 'pending',
      },
    });

    await this.keywords.reindexProductKeywords(created.id, dto.keywords);
    if (Array.isArray(dto.variationTypes)) {
      await this.variations.replaceForProduct(created.id, dto.variationTypes);
    }
    if (Array.isArray(dto.sizeProfiles)) {
      await this.sizing.replaceForProduct(created.id, dto.sizeProfiles);
    }
    const withKw = await this.prisma.product.findUnique({
      where: { id: created.id },
      include: {
        keywords: { include: { keyword: true } },
        variationTypes: { include: { options: true } },
        sizeProfiles: { include: { sizes: true, fitChoices: true } },
      },
    });
    return productToDto(withKw ?? created);
  }

  async patchProduct(
    user: AccessTokenPayload,
    productId: number,
    dto: UpdateArtisanProductDto,
  ) {
    const userId = this.requireArtisan(user);

    const existing = await this.prisma.product.findFirst({
      where: { id: productId, providerId: userId, ...activeProductWhere },
    });
    if (!existing) {
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });
    }
    const category =
      dto.category !== undefined
        ? dto.category
          ? normalizeProductCategory(dto.category)
          : null
        : existing.category;
    const designedFor =
      dto.designedFor !== undefined
        ? normalizeProductAudiences(dto.designedFor)
        : existing.designedFor;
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

    const reviewFields = ['name', 'description', 'price', 'priceMin', 'priceMax', 'originalPrice', 'images', 'category', 'productType', 'fulfillmentType', 'designedFor', 'materials', 'tags', 'stockCount', 'estimatedDelivery', 'estimatedDeliveryDays', 'variationTypes', 'sizeProfiles'];
    if (existing.status === 'approved' && reviewFields.some((field) => (dto as any)[field] !== undefined)) {
      const current = await this.prisma.product.findUnique({
        where: { id: productId },
        include: { variationTypes: { include: { options: true } }, sizeProfiles: { include: { sizes: true, fitChoices: true } } },
      });
      if (!current) throw new NotFoundException('Product not found');
      const proposedData = {
        name: dto.name ?? current.name,
        description: dto.description ?? current.description,
        category: dto.category !== undefined ? category : current.category,
        productType: dto.productType !== undefined ? dto.productType?.trim() || null : current.productType,
        fulfillmentType: dto.fulfillmentType !== undefined ? dto.fulfillmentType : current.fulfillmentType,
        designedFor: dto.designedFor !== undefined ? designedFor : current.designedFor,
        price: dto.priceMin ?? dto.price ?? current.price,
        priceMin: dto.priceMin ?? current.priceMin,
        priceMax: dto.priceMax ?? current.priceMax,
        originalPrice: dto.priceMax ?? dto.originalPrice ?? current.originalPrice,
        currency: dto.currency ?? current.currency,
        images: dto.images ?? current.images,
        materials: dto.materials ?? current.materials,
        tags: dto.tags ?? current.tags,
        stockCount: dto.stockCount ?? current.stockCount,
        estimatedDelivery: dto.estimatedDelivery ?? current.estimatedDelivery,
        estimatedDeliveryDays: dto.estimatedDeliveryDays ?? current.estimatedDeliveryDays,
        metaTitle: dto.metaTitle ?? current.metaTitle,
        metaDescription: dto.metaDescription ?? current.metaDescription,
        variationTypes: dto.variationTypes ?? current.variationTypes,
        sizeProfiles: dto.sizeProfiles ?? current.sizeProfiles,
      };
      const currentValues: Record<string, unknown> = {
        name: current.name,
        description: current.description,
        price: current.price,
        priceMin: current.price,
        priceMax: current.originalPrice,
        originalPrice: current.originalPrice,
        images: current.images,
        category: current.category,
        productType: current.productType,
        fulfillmentType: current.fulfillmentType,
        designedFor: current.designedFor,
        materials: current.materials,
        tags: current.tags,
        stockCount: current.stockCount,
        estimatedDelivery: current.estimatedDelivery,
        estimatedDeliveryDays: current.estimatedDeliveryDays,
        variationTypes: current.variationTypes,
        sizeProfiles: current.sizeProfiles,
      };
      const changedFields = reviewFields.filter((field) => {
        if ((dto as any)[field] === undefined) return false;
        return !productValuesEqual(currentValues[field], (proposedData as any)[field], field === 'images');
      });
      if (changedFields.length === 0) return { ...productToDto(existing), revisionStatus: null, changedFields: [] };
      try {
        await this.prisma.productRevision.create({ data: { productId, artisanId: userId, baseVersion: current.version, proposedData: proposedData as any, changedFields } });
      } catch (error) {
        if ((error as any)?.code === 'P2002') throw new BadRequestException({ message: 'This product already has a pending revision', code: 'PENDING_PRODUCT_REVISION' });
        throw error;
      }
      const admins = await this.prisma.user.findMany({ where: { roles: { some: { role: { name: 'admin' } } } }, select: { id: true } });
      await Promise.all(admins.map((admin) => this.notifications.create({ userId: admin.id, type: 'system', title: 'Product revision submitted', body: `${current.name} has a pending artisan update for review.`, link: `/admin/products/${productId}`, idempotencyKey: `product-revision:${productId}:${current.version}:admin:${admin.id}` })));
      await this.notifications.create({ userId, type: 'system', title: 'Product update submitted', body: `Your changes to ${current.name} were submitted for admin review.`, link: `/artisan/dashboard?tab=products&productId=${productId}`, idempotencyKey: `product-revision:${productId}:${current.version}:submitted` });
      return { ...productToDto(existing), revisionStatus: 'pending', changedFields };
    }

    const updated = await this.prisma.product.update({
      where: { id: productId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        // Price: priceMin takes priority over legacy price field
        ...(dto.priceMin !== undefined
          ? { price: dto.priceMin }
          : dto.price !== undefined
            ? { price: dto.price }
            : {}),
        // priceMax stored as originalPrice
        ...(dto.priceMax !== undefined
          ? { originalPrice: dto.priceMax }
          : dto.originalPrice !== undefined
            ? { originalPrice: dto.originalPrice }
            : {}),
        ...(dto.currency !== undefined ? { currency: dto.currency } : {}),
        ...(dto.images !== undefined ? { images: dto.images ?? [] } : {}),
        ...(dto.category !== undefined
          ? {
              category: dto.category
                ? normalizeProductCategory(dto.category)
                : null,
            }
          : {}),
        ...(dto.productType !== undefined
          ? { productType: dto.productType?.trim() || null }
          : {}),
        ...(dto.fulfillmentType !== undefined
          ? { fulfillmentType: dto.fulfillmentType }
          : {}),
        ...(dto.designedFor !== undefined
          ? {
              designedFor,
              audienceClassificationStatus:
                designedFor.length > 0 ? 'classified' : 'unclassified',
              audienceClassifiedAt:
                designedFor.length > 0 ? new Date() : null,
              audienceClassifiedById:
                designedFor.length > 0 ? userId : null,
            }
          : {}),
        ...(dto.materials !== undefined ? { materials: dto.materials } : {}),
        ...(dto.tags !== undefined ? { tags: dto.tags } : {}),
        ...(dto.featured !== undefined ? { featured: dto.featured } : {}),
        ...(dto.isBestSeller !== undefined
          ? { isBestSeller: dto.isBestSeller }
          : {}),
        ...(dto.isTrending !== undefined ? { isTrending: dto.isTrending } : {}),
        ...(dto.isNewArrival !== undefined
          ? { isNewArrival: dto.isNewArrival }
          : {}),
        ...(dto.discountPercent !== undefined
          ? { discountPercent: dto.discountPercent }
          : {}),
        ...(dto.estimatedDelivery !== undefined
          ? { estimatedDelivery: dto.estimatedDelivery }
          : {}),
        ...(dto.estimatedDeliveryDays !== undefined
          ? { estimatedDeliveryDays: dto.estimatedDeliveryDays }
          : {}),
        ...(dto.metaTitle !== undefined ? { metaTitle: dto.metaTitle } : {}),
        ...(dto.metaDescription !== undefined
          ? { metaDescription: dto.metaDescription }
          : {}),
        ...(dto.stockCount !== undefined ? { stockCount: dto.stockCount } : {}),
      },
    });

    await this.keywords.reindexProductKeywords(productId, dto.keywords);
    if (Array.isArray(dto.variationTypes)) {
      await this.variations.replaceForProduct(productId, dto.variationTypes);
    }
    if (Array.isArray(dto.sizeProfiles)) {
      await this.sizing.replaceForProduct(productId, dto.sizeProfiles);
    }
    const withKw = await this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        keywords: { include: { keyword: true } },
        variationTypes: { include: { options: true } },
        sizeProfiles: { include: { sizes: true, fitChoices: true } },
      },
    });
    return productToDto(withKw ?? updated);
  }

  async deleteProduct(user: AccessTokenPayload, productId: number) {
    const userId = this.requireArtisan(user);

    const existing = await this.prisma.product.findFirst({
      where: { id: productId, providerId: userId, ...activeProductWhere },
    });
    if (!existing) {
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });
    }

    await this.prisma.product.delete({ where: { id: productId } });
    return { success: true };
  }

  async getFilterMeta() {
    const [categories, serviceCategoryRows, locationRows] = await Promise.all([
      this.prisma.artisanProfile.findMany({
        where: { status: 'approved' },
        distinct: ['category'],
        select: { category: true },
      }),
      this.prisma.artisanProfile.findMany({
        where: { status: 'approved', NOT: { serviceCategories: { equals: [] } } },
        select: { serviceCategories: true },
      }),
      this.prisma.artisanProfile.findMany({
        where: { status: 'approved' },
        select: { location: true, city: true },
      }),
    ]);

    const serviceCategories = new Set<string>();
    for (const row of serviceCategoryRows) {
      for (const item of asArrayFromComma(row.serviceCategories)) {
        serviceCategories.add(item);
      }
    }

    const locations = new Set<string>();
    for (const row of locationRows) {
      if (row.location) locations.add(row.location);
      if (row.city) locations.add(row.city);
    }

    return {
      categories: categories
        .map((c) => c.category)
        .filter((c): c is string => Boolean(c))
        .sort(),
      serviceCategories: mergeServiceCategoryNames([...serviceCategories]),
      availableServiceCategories: SERVICE_CATEGORIES.map((c) => ({
        id: c.id,
        name: c.name,
      })),
      locations: [...locations].sort(),
    };
  }

  async getRushOrderConfig(artisanId: number) {
    const profile = await this.prisma.artisanProfile.findUnique({
      where: { userId: artisanId },
    });
    if (!profile) {
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });
    }
    return {
      rushOrderEnabled: profile.rushOrderEnabled ?? false,
      surchargePercent: profile.rushOrderSurchargePercent ?? 25,
    };
  }

  async getAll(
    page?: number,
    pageSize?: number,
    filters?: {
      category?: string;
      country?: string;
      state?: string;
      city?: string;
      isCustomOrderEligible?: boolean;
      websiteUrl?: string | null;
      instagramUrl?: string | null;
      facebookUrl?: string | null;
      xUrl?: string | null;
      linkedinUrl?: string | null;
      sort?: string;
    },
  ) {
    const safePage = Math.max(1, page ?? 1);
    const safePageSize = Math.max(1, Math.min(100, pageSize ?? 20));
    const sortByCustomOrderRank = filters?.sort === 'customOrderRank';

    const where: any = { status: 'approved' };
    if (filters?.category) {
      where.category = { equals: filters.category, mode: 'insensitive' };
    }
    if (filters?.country) {
      where.country = { equals: filters.country, mode: 'insensitive' };
    }
    if (filters?.state) {
      where.state = { equals: filters.state, mode: 'insensitive' };
    }
    if (filters?.city) {
      where.city = { equals: filters.city, mode: 'insensitive' };
    }
    // sort=customOrderRank implies eligible-only discovery
    if (sortByCustomOrderRank || filters?.isCustomOrderEligible === true) {
      where.isCustomOrderEligible = true;
    } else if (filters?.isCustomOrderEligible === false) {
      where.isCustomOrderEligible = false;
    }

    const totalItems = await this.prisma.artisanProfile.count({ where });
    const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));

    let orderedIds: number[] | null = null;
    if (sortByCustomOrderRank) {
      // Rank sort with NULLS LAST (no rank → end). compositeRank is never exposed publicly.
      // Apply the same filters as `where` via Prisma first, then order IDs in SQL.
      const eligibleIds = (
        await this.prisma.artisanProfile.findMany({
          where,
          select: { userId: true },
        })
      ).map((a) => a.userId);

      if (eligibleIds.length === 0) {
        orderedIds = [];
      } else {
        const ranked = await this.prisma.$queryRawUnsafe<{ userId: number }[]>(
          `
          SELECT ap."userId" AS "userId"
          FROM "ArtisanProfile" ap
          LEFT JOIN "CustomOrderRank" r ON r."artisanId" = ap."userId"
          WHERE ap."userId" = ANY($1::int[])
          ORDER BY r."compositeRank" DESC NULLS LAST, ap.rating DESC, ap."userId" ASC
          LIMIT $2 OFFSET $3
          `,
          eligibleIds,
          safePageSize,
          (safePage - 1) * safePageSize,
        );
        orderedIds = ranked.map((r) => r.userId);
      }
    }

    const artisans = await this.prisma.artisanProfile.findMany({
      where: orderedIds
        ? { userId: { in: orderedIds } }
        : where,
      ...(orderedIds
        ? {}
        : {
            skip: (safePage - 1) * safePageSize,
            take: safePageSize,
            orderBy: { rating: 'desc' as const },
          }),
      include: {
        user: true,
        products: {
          where: { status: 'approved', deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 3,
          select: {
            id: true,
            name: true,
            images: true,
            imageUrl: true,
          },
        },
      },
    });

    if (orderedIds) {
      const byId = new Map(artisans.map((a) => [a.userId, a]));
      artisans.length = 0;
      for (const id of orderedIds) {
        const a = byId.get(id);
        if (a) artisans.push(a);
      }
    }

    const counts = await this.countPublicProductsByProvider(
      artisans.map((a) => a.userId),
    );

    const data = artisans.map((a) =>
      this.toPublicArtisan(a, a.user, counts.get(a.userId) ?? 0, a.products),
    );

    return {
      data,
      pagination: {
        page: safePage,
        pageSize: safePageSize,
        totalPages,
        totalItems,
      },
    };
  }

  /** Public artisan detail — same productCount filter as listing / :id/products. */
  async getById(artisanId: number) {
    const profile = await this.prisma.artisanProfile.findFirst({
      where: { userId: artisanId, status: 'approved' },
      include: {
        user: true,
        keywords: { include: { keyword: true } },
      },
    });
    if (!profile) {
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });
    }
    const productCount = await this.prisma.product.count({
      where: { providerId: artisanId, ...publicProductWhere },
    });
    return this.toPublicArtisan(profile, profile.user, productCount);
  }

  /** Public product list for an artisan (approved + not soft-deleted only). */
  async listPublicProducts(artisanId: number, page?: number, pageSize?: number) {
    const profile = await this.prisma.artisanProfile.findFirst({
      where: { userId: artisanId, status: 'approved' },
      select: { userId: true },
    });
    if (!profile) {
      throw new NotFoundException({
        message: 'Not found',
        code: 'RESOURCE_NOT_FOUND',
      });
    }

    const safePage = Math.max(1, page ?? 1);
    const safePageSize = Math.max(1, Math.min(100, pageSize ?? 20));
    const where = { providerId: artisanId, ...publicProductWhere };

    const totalItems = await this.prisma.product.count({ where });
    const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
    const items = await this.prisma.product.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip: (safePage - 1) * safePageSize,
      take: safePageSize,
    });

    return {
      data: items.map((p) => productToDto(p)),
      pagination: {
        page: safePage,
        pageSize: safePageSize,
        totalPages,
        totalItems,
      },
    };
  }

  private async countPublicProductsByProvider(
    providerIds: number[],
  ): Promise<Map<number, number>> {
    const map = new Map<number, number>();
    if (providerIds.length === 0) return map;

    const rows = await this.prisma.product.groupBy({
      by: ['providerId'],
      where: {
        providerId: { in: providerIds },
        ...publicProductWhere,
      },
      _count: { _all: true },
    });
    for (const row of rows) {
      if (row.providerId != null) map.set(row.providerId, row._count._all);
    }
    return map;
  }

  private toPublicArtisan(
    a: {
      userId: number;
      brandName: string | null;
      businessName: string | null;
      description: string | null;
      location: string | null;
      city: string | null;
      state: string | null;
      country: string | null;
      category: string | null;
      images: string[];
      heroImage: string | null;
      rating: number;
      reviewCount: number;
      verified: boolean;
      featured: boolean;
      customOrdersEnabled?: boolean;
      isCustomOrderEligible?: boolean;
      websiteUrl?: string | null;
      instagramUrl?: string | null;
      facebookUrl?: string | null;
      xUrl?: string | null;
      linkedinUrl?: string | null;
      metaTitle?: string | null;
      metaDescription?: string | null;
      keywords?: { keyword: { term: string } }[];
    },
    user: { name: string },
    productCount: number,
    products?: {
      id: number;
      name: string;
      images: string[];
      imageUrl: string | null;
    }[],
  ) {
    const productPreviews = (products ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      imageUrl: p.images?.[0] ?? p.imageUrl ?? null,
    }));

    return {
      id: a.userId,
      name: user.name,
      brandName: a.brandName ?? user.name,
      businessName: a.businessName ?? null,
      description: a.description ?? null,
      location: a.location ?? a.city ?? null,
      city: a.city ?? null,
      state: a.state ?? null,
      country: a.country ?? null,
      category: a.category ?? null,
      images: a.images ?? [],
      heroImage: a.heroImage ?? null,
      rating: a.rating ?? 0,
      reviewCount: a.reviewCount ?? 0,
      verified: a.verified ?? false,
      featured: a.featured ?? false,
      productCount,
      productPreviews,
      customOrdersEnabled: a.customOrdersEnabled ?? false,
      // Public: eligibility only — never approvedBy/approvedAt / scores / ranks.
      isCustomOrderEligible:
        a.isCustomOrderEligible ?? a.customOrdersEnabled ?? false,
      websiteUrl: a.websiteUrl ?? null,
      instagramUrl: a.instagramUrl ?? null,
      facebookUrl: a.facebookUrl ?? null,
      xUrl: a.xUrl ?? null,
      linkedinUrl: a.linkedinUrl ?? null,
      metaTitle: a.metaTitle ?? null,
      metaDescription: a.metaDescription ?? null,
      keywords: (a.keywords ?? []).map((k) => ({ term: k.keyword.term })),
    };
  }
}
