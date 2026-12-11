import { Injectable } from '@nestjs/common';
import { activeProductWhere } from '../common/active-product';
import { catalogueProviderFilter } from '../common/canonical-storefronts';
import { PrismaService } from '../database/prisma.service';
import { artisanDisplayName, productToDto, toTagArray } from '../common/product-mapper';
import { toStringList } from '../common/string-list';

function splitCsv(value: string | null) {
  return toTagArray(value);
}

function providerToDto(user: any, ap: any) {
  return {
    id: user.id,
    brandName: ap.brandName ?? user.name,
    firstName: ap.firstName ?? null,
    lastName: ap.lastName ?? null,
    about: ap.about ?? null,
    city: ap.city ?? null,
    state: ap.state ?? null,
    phone: user.phone ?? null,
    email: user.email,
    rating: ap.rating ?? 0,
    reviewCount: ap.reviewCount ?? 0,
    verified: ap.verified ?? false,
    featured: ap.featured ?? false,
    estimatedDeliveryDays: ap.estimatedDeliveryDays ?? 7,
    heroImage: ap.heroImage ?? null,
    customOrdersEnabled: ap.customOrdersEnabled ?? false,
    isCustomOrderEligible: ap.isCustomOrderEligible ?? ap.customOrdersEnabled ?? false,
    category: ap.category ?? null,
    styleTags: splitCsv(ap.styleTags),
    serviceCategories: toStringList(ap.serviceCategories),
    metaTitle: ap.metaTitle ?? null,
    metaDescription: ap.metaDescription ?? null,
    keywords: (ap.keywords ?? []).map((k: any) => ({
      term: k.keyword?.term ?? k.term,
    })),
  };
}

/** Higher = more relevant. Never returned in API responses. */
function productRelevance(p: any, q: string): number {
  const n = (p.name ?? '').toLowerCase();
  const cat = (p.category ?? '').toLowerCase();
  const desc = (p.description ?? '').toLowerCase();
  const tags = (p.tags ?? '').toLowerCase();
  const materials = (p.materials ?? '').toLowerCase();
  const styleTags = splitCsv(p.styleTags)
    .join(' ')
    .toLowerCase();
  const kwTerms = (p.keywords ?? []).map((k: any) =>
    (k.keyword?.term ?? k.term ?? '').toLowerCase(),
  );
  if (n === q) return 1000;
  if (n.startsWith(q)) return 800;
  if (n.includes(q)) return 600;
  if (kwTerms.some((t: string) => t === q)) return 500;
  if (kwTerms.some((t: string) => t.includes(q))) return 420;
  if ((p.productType ?? '').toLowerCase().includes(q)) return 380;
  if (cat === q || cat.includes(q)) return 350;
  if (tags.includes(q) || styleTags.includes(q)) return 250;
  if (materials.includes(q)) return 200;
  if (desc.includes(q)) return 100;
  return 0;
}

function providerRelevance(u: any, q: string): number {
  const ap = u.artisanProfile;
  const brand = (ap?.brandName ?? u.name ?? '').toLowerCase();
  const business = (ap?.businessName ?? '').toLowerCase();
  const about = (ap?.about ?? ap?.description ?? '').toLowerCase();
  const cats = toStringList(ap?.serviceCategories).map((c) => c.toLowerCase());
  const category = (ap?.category ?? '').toLowerCase();
  const city = (ap?.city ?? '').toLowerCase();
  const state = (ap?.state ?? '').toLowerCase();
  const country = (ap?.country ?? '').toLowerCase();
  const location = (ap?.location ?? '').toLowerCase();
  const styleTags = splitCsv(ap?.styleTags)
    .join(' ')
    .toLowerCase();
  const kwTerms = (ap?.keywords ?? []).map((k: any) =>
    (k.keyword?.term ?? '').toLowerCase(),
  );
  if (brand === q || business === q) return 1000;
  if (brand.startsWith(q) || business.startsWith(q)) return 800;
  if (brand.includes(q) || business.includes(q)) return 600;
  if (kwTerms.some((t: string) => t === q)) return 500;
  if (kwTerms.some((t: string) => t.includes(q))) return 420;
  if (
    category.includes(q) ||
    cats.some((c) => c.includes(q)) ||
    styleTags.includes(q)
  )
    return 350;
  if (
    city.includes(q) ||
    state.includes(q) ||
    country.includes(q) ||
    location.includes(q)
  )
    return 280;
  if (about.includes(q)) return 100;
  return 0;
}

@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(q: string, type: string) {
    if (!q || q.trim().length < 2) {
      return { products: [], providers: [], categories: [] };
    }

    const query = q.trim();
    const qLower = query.toLowerCase();
    const t = type || 'all';

    const categories = [
      { id: 'tailoring', name: 'Tailoring' },
      { id: 'shoemaking', name: 'Shoemaking' },
      { id: 'beauty', name: 'Beauty' },
      { id: 'leatherwork', name: 'Leatherwork' },
      { id: 'crafts', name: 'Crafts' },
      { id: 'canvas', name: 'Canvas' },
    ];

    const includeProducts = t === 'all' || t === 'products';
    const includeProviders = t === 'all' || t === 'providers';
    const includeCategories = t === 'all' || t === 'categories';
    const hiddenProviders = await catalogueProviderFilter(this.prisma);
    const hidden = new Set(hiddenProviders?.notIn ?? []);

    const [products, providers] = await Promise.all([
      includeProducts
        ? this.prisma.product.findMany({
            where: {
              status: 'approved',
              ...activeProductWhere,
              ...(hiddenProviders ? { providerId: hiddenProviders } : {}),
              OR: [
                { name: { contains: qLower, mode: 'insensitive' } },
                { productType: { contains: qLower, mode: 'insensitive' } },
                { description: { contains: qLower, mode: 'insensitive' } },
                { materials: { contains: qLower, mode: 'insensitive' } },
                { tags: { contains: qLower, mode: 'insensitive' } },
                { category: { contains: qLower, mode: 'insensitive' } },
                { sizeProfiles: { some: { productType: { contains: qLower, mode: 'insensitive' } } } },
                {
                  keywords: {
                    some: {
                      keyword: {
                        term: { contains: qLower, mode: 'insensitive' },
                      },
                    },
                  },
                },
              ],
            },
            include: {
              keywords: { include: { keyword: true } },
              provider: {
                select: {
                  name: true,
                  artisanProfile: { select: { brandName: true, businessName: true } },
                },
              },
            },
            take: 40,
          })
        : Promise.resolve([]),
      includeProviders
        ? this.prisma.user.findMany({
            where: {
              roles: { some: { role: { name: 'artisan' } } },
              artisanProfile: { status: 'approved' },
              OR: [
                { name: { contains: qLower, mode: 'insensitive' } },
                {
                  artisanProfile: {
                    brandName: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    businessName: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    about: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    description: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    category: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    city: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    state: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    country: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    location: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    styleTags: { contains: qLower, mode: 'insensitive' },
                  },
                },
                {
                  artisanProfile: {
                    serviceCategories: { hasSome: [query] },
                  },
                },
                {
                  artisanProfile: {
                    keywords: {
                      some: {
                        keyword: {
                          term: { contains: qLower, mode: 'insensitive' },
                        },
                      },
                    },
                  },
                },
              ],
            } as any,
            include: {
              artisanProfile: {
                include: { keywords: { include: { keyword: true } } },
              },
            },
            take: 40,
          })
        : Promise.resolve([]),
    ]);

    const seenProductIds = new Set<number>();
    const rankedProducts = (products as any[])
      .filter((p) => {
        const id = Number(p.id);
        if (!Number.isFinite(id) || seenProductIds.has(id)) return false;
        seenProductIds.add(id);
        return true;
      })
      .map((p) => ({ p, score: productRelevance(p, qLower) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map(({ p }) => ({
        ...productToDto(p),
        artisanName: artisanDisplayName(p.provider),
        artisanId: p.providerId ?? null,
      }));

    const rankedProviders = (providers as any[])
      .filter((u) => !hidden.has(Number(u.id)))
      .map((u) => ({ u, score: providerRelevance(u, qLower) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map(({ u }) => providerToDto(u, u.artisanProfile));

    return {
      products: rankedProducts,
      providers: rankedProviders,
      categories: includeCategories
        ? categories
            .filter(
              (c) =>
                c.id.includes(qLower) ||
                c.name.toLowerCase().includes(qLower),
            )
            .slice(0, 10)
        : [],
    };
  }
}
