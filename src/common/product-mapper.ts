export function artisanDisplayName(provider?: {
  name?: string | null;
  artisanProfile?: { brandName?: string | null; businessName?: string | null } | null;
} | null): string | null {
  const brand = provider?.artisanProfile?.brandName?.trim();
  const business = provider?.artisanProfile?.businessName?.trim();
  const person = provider?.name?.trim();
  return brand || business || person || null;
}

export const productArtisanInclude = {
  provider: {
    select: {
      id: true,
      name: true,
      artisanProfile: {
        select: { brandName: true, businessName: true },
      },
    },
  },
} as const;

function toIsoTimestamp(value?: Date | string | null): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function toTagArray(value: string | null | undefined): string[] {
  if (!value) return [];
  return value.split(',').map((s) => s.trim()).filter(Boolean);
}

export function buildPriceRange(p: {
  price?: number | null;
  originalPrice?: number | null;
}): { min: number; max: number } {
  const min = typeof p.price === 'number' ? p.price : 0;
  const max = p.originalPrice ?? min;
  return { min, max };
}

export function productToDto(p: {
  id: number;
  name: string;
  description?: string | null;
  price?: number | null;
  originalPrice?: number | null;
  currency?: string | null;
  estimatedDeliveryDays?: number | null;
  estimatedDelivery?: string | null;
  materials?: string | null;
  tags?: string | null;
  images?: string[] | null;
  imageUrl?: string | null;
  category?: string | null;
  productType?: string | null;
  fulfillmentType?: string | null;
  providerId?: number | null;
  featured?: boolean | null;
  isBestSeller?: boolean | null;
  isTrending?: boolean | null;
  isNewArrival?: boolean | null;
  discountPercent?: number | null;
  status?: string | null;
  customisationRequired?: boolean | null;
  designedFor?: string[] | null;
  audienceClassificationStatus?: string | null;
  stockCount?: number | null;
  metaTitle?: string | null;
  metaDescription?: string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  keywords?: { keyword: { term: string } }[] | { term: string }[];
  variationTypes?: any[];
  sizeProfiles?: any[];
}) {
  const createdAt = toIsoTimestamp(p.createdAt);
  const updatedAt = toIsoTimestamp(p.updatedAt);
  const keywords = Array.isArray(p.keywords)
    ? p.keywords.map((k: any) =>
        k?.keyword?.term != null ? { term: k.keyword.term } : { term: k.term },
      )
    : [];
  return {
    id: p.id,
    name: p.name,
    description: p.description ?? '',
    priceRange: buildPriceRange(p),
    currency: p.currency ?? 'NGN',
    estimatedDeliveryDays: p.estimatedDeliveryDays ?? 7,
    estimatedDelivery: p.estimatedDelivery ?? null,
    materials: p.materials ?? '',
    tags: toTagArray(p.tags ?? null),
    images: Array.isArray(p.images) ? p.images : (p.imageUrl ? [p.imageUrl] : []),
    category: p.category ?? null,
    productType: p.productType ?? null,
    fulfillmentType: p.fulfillmentType ?? null,
    providerId: p.providerId ?? null,
    featured: p.featured ?? false,
    isBestSeller: p.isBestSeller ?? false,
    isTrending: p.isTrending ?? false,
    isNewArrival: p.isNewArrival ?? false,
    discountPercent: p.discountPercent ?? null,
    originalPrice: p.originalPrice ?? null,
    status: p.status ?? null,
    customisationRequired: p.customisationRequired ?? false,
    designedFor: Array.isArray(p.designedFor) ? p.designedFor : [],
    audienceClassificationStatus:
      p.audienceClassificationStatus ?? 'unclassified',
    stockCount: p.stockCount ?? null,
    metaTitle: p.metaTitle ?? null,
    metaDescription: p.metaDescription ?? null,
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    keywords,
    ...(Array.isArray(p.variationTypes)
      ? {
          variationTypes: p.variationTypes.map((vt: any) => ({
            id: vt.id,
            typeName: vt.typeName,
            isEnabled: vt.isEnabled !== false,
            isRequired: !!vt.isRequired,
            options: Array.isArray(vt.options)
              ? [...vt.options]
                  .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0))
                  .map((o: any) => {
                    const soldOut =
                      o.isAvailable === false ||
                      (o.stockCount != null && o.stockCount === 0);
                    return {
                      id: o.id,
                      label: o.label,
                      value: o.value,
                      colorHex: o.colorHex ?? null,
                      priceOverride: o.priceOverride ?? null,
                      stockCount: o.stockCount ?? null,
                      isAvailable: !soldOut,
                      position: o.position ?? 0,
                    };
                  })
              : [],
          })),
        }
      : {}),
    ...(Array.isArray(p.sizeProfiles)
      ? {
          sizeProfiles: [...p.sizeProfiles]
            .sort((a: any, b: any) => String(a.audience).localeCompare(String(b.audience)))
            .map((profile: any) => ({
              id: profile.id,
              audience: profile.audience,
              productType: profile.productType,
              sizingSystem: profile.sizingSystem,
              unit: profile.unit,
              measurementDefinitions: Array.isArray(profile.measurementDefinitions)
                ? profile.measurementDefinitions
                : [],
              isMadeToMeasure: profile.isMadeToMeasure === true,
              instructions: profile.instructions ?? null,
              illustrationUrl: profile.illustrationUrl ?? null,
              version: profile.version ?? 1,
              sizes: Array.isArray(profile.sizes)
                ? [...profile.sizes]
                    .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0))
                    .map((size: any) => ({
                      id: size.id,
                      label: size.label,
                      measurements: size.measurements ?? {},
                      position: size.position ?? 0,
                    }))
                : [],
              fitChoices: Array.isArray(profile.fitChoices)
                ? [...profile.fitChoices]
                    .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0))
                    .map((fit: any) => ({
                      id: fit.id,
                      label: fit.label,
                      description: fit.description,
                      illustrationUrl: fit.illustrationUrl ?? null,
                      position: fit.position ?? 0,
                    }))
                : [],
              createdAt: toIsoTimestamp(profile.createdAt),
              updatedAt: toIsoTimestamp(profile.updatedAt),
            })),
        }
      : {}),
  };
}
