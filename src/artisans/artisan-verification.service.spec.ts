import { ArtisanVerificationService } from './artisan-verification.service';

describe('ArtisanVerificationService document identity rules', () => {
  const user = { sub: 7, role: 'artisan' } as any;

  it('persists a named Other document and returns its stable key', async () => {
    const prisma: any = {
      artisanVerificationDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 1,
          artisanId: 7,
          fileType: 'other',
          documentName: 'Trade licence',
          documentKey: 'other:trade-licence',
          fileUrl: 'https://cdn.test/doc.pdf',
          status: 'pending',
          notes: null,
          createdAt: new Date('2026-11-29T00:00:00Z'),
          updatedAt: new Date('2026-11-29T00:00:00Z'),
        }),
      },
    };
    const service = new ArtisanVerificationService(prisma);
    const result = await service.uploadDocument(user, 'other', 'https://cdn.test/doc.pdf', {
      documentName: 'Trade licence',
    });
    expect(result.documentName).toBe('Trade licence');
    expect(result.documentKey).toBe('other:trade-licence');
    expect(prisma.artisanVerificationDocument.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ documentName: 'Trade licence' }) }),
    );
  });

  it('blocks replacement while pending or approved', async () => {
    const prisma: any = {
      artisanVerificationDocument: {
        findFirst: jest.fn().mockResolvedValue({ status: 'pending' }),
      },
    };
    const service = new ArtisanVerificationService(prisma);
    await expect(service.uploadDocument(user, 'id', 'https://cdn.test/id.jpg')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_REPLACEMENT_NOT_ALLOWED' }),
    });
  });
});
