import { ArtisanPayoutService } from './artisan-payout.service';

const actor = (id: number) => ({ sub: id, email: `${id}@test.local`, role: 'admin' as const });

describe('Finance stage claims', () => {
  function setup(mainAdminIds = '') {
    const payout: any = {
      id: 10,
      orderId: 1,
      status: 'requested',
      fundingRequired: true,
      approvedAmount: null,
      requestedAmount: 3000,
      fundingClaimedById: null,
      fundingClaimedAt: null,
      transferClaimedById: null,
      transferClaimedAt: null,
      verificationClaimedById: null,
      verificationClaimedAt: null,
      transfers: [],
      order: { id: 1, providerId: 37, customerId: 15, productId: 122, isTestOrder: true, testReference: 'TEST-1' },
    };
    const prisma: any = {
      orderArtisanPayout: {
        findUnique: jest.fn().mockResolvedValue(payout),
        findMany: jest.fn().mockResolvedValue([payout]),
        updateMany: jest.fn().mockImplementation(async ({ data }: any) => {
          if (payout.fundingClaimedById != null) return { count: 0 };
          payout.fundingClaimedById = data.fundingClaimedById;
          payout.fundingClaimedAt = data.fundingClaimedAt;
          return { count: 1 };
        }),
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: 37, name: 'Test artisan', email: 'artisan@test.local' }]) },
      orderArtisanPayoutEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const capabilities = { assertCapability: jest.fn().mockResolvedValue(undefined), listCapabilities: jest.fn().mockResolvedValue(['payout_amount_approve']) };
    const config = { get: jest.fn().mockImplementation((key: string) => key === 'MAIN_ADMIN_USER_IDS' ? mainAdminIds : '') };
    return { service: new ArtisanPayoutService(prisma, {} as any, capabilities as any, config as any), prisma, capabilities };
  }

  it('allows exactly one concurrent funding claim', async () => {
    const { service, prisma } = setup();
    const results = await Promise.allSettled([
      service.claimFinanceStage(actor(101), 1, 'funding'),
      service.claimFinanceStage(actor(102), 1, 'funding'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(prisma.orderArtisanPayoutEvent.create).toHaveBeenCalledTimes(1);
  });

  it('requires the stage capability before claiming', async () => {
    const { service, capabilities } = setup();
    capabilities.assertCapability.mockRejectedValueOnce(new Error('denied'));
    await expect(service.claimFinanceStage(actor(101), 1, 'funding')).rejects.toThrow('denied');
  });

  it('lets a Finance manager view every queue without granting payout authority', async () => {
    const { service, capabilities } = setup();
    capabilities.listCapabilities.mockResolvedValue(['finance_staff_manage']);
    const queues = await service.listFinanceQueues(actor(9));
    expect(queues).toEqual(expect.objectContaining({ funding: expect.any(Array), transfer: expect.any(Array), verification: expect.any(Array) }));
    expect(capabilities.assertCapability).not.toHaveBeenCalled();
  });

  it('lets an ID configured as Main Admin view every queue with no Finance capabilities', async () => {
    const { service, capabilities } = setup('9');
    capabilities.listCapabilities.mockResolvedValue([]);
    const queues = await service.listFinanceQueues(actor(9));
    expect(queues).toEqual(expect.objectContaining({ funding: expect.any(Array), transfer: expect.any(Array), verification: expect.any(Array) }));
  });

  it('keeps payout actions capability-protected for a Finance manager', async () => {
    const { service, capabilities } = setup('9');
    capabilities.listCapabilities.mockResolvedValue([]);
    capabilities.assertCapability.mockRejectedValueOnce(new Error('denied'));
    await expect(service.claimFinanceStage(actor(9), 1, 'funding')).rejects.toThrow('denied');
    expect(capabilities.assertCapability).toHaveBeenCalledWith(9, 'payout_amount_approve');
  });
});
