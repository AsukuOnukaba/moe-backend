import { OrderMilestoneService } from './order-milestone.service';

describe('OrderMilestoneService', () => {
  it('blocks milestone exceeding total payable without exception', async () => {
    const svc = new OrderMilestoneService(
      {
        orderArtisanPayout: {
          findUnique: jest.fn(async () => ({
            id: 1,
            currency: 'NGN',
            totalPayableAmount: 10000,
            milestones: [{ approvedAmount: 8000 }],
          })),
        },
      } as never,
      { assertCapability: jest.fn(async () => undefined) } as never,
    );
    await expect(
      svc.createMilestone(
        { sub: 1, email: 'a@x.com', role: 'admin' },
        9,
        {
          kind: 'intermediate',
          name: 'Mid',
          approvedAmount: 5000,
        },
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MILESTONE_TOTAL_EXCEEDED' }),
    });
  });

  it('blocks final milestone without quality/delivery eligibility', async () => {
    const svc = new OrderMilestoneService(
      {
        order: {
          findUnique: jest.fn(async () => ({
            id: 3,
            qualityReviewStatus: 'submitted',
            fulfillmentStatus: null,
            finalPayoutReviewEligible: false,
            artisanPayout: {
              status: 'requested',
              milestones: [{ id: 7, kind: 'final', status: 'planned' }],
            },
          })),
        },
        dispute: { count: jest.fn(async () => 0) },
      } as never,
      { assertCapability: jest.fn(async () => undefined) } as never,
    );
    await expect(
      svc.markMilestoneEligible(
        { sub: 1, email: 'a@x.com', role: 'admin' },
        3,
        7,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FINAL_MILESTONE_NOT_ELIGIBLE' }),
    });
  });

  it('blocks a final milestone while an order dispute is open', async () => {
    const svc = new OrderMilestoneService(
      {
        order: {
          findUnique: jest.fn(async () => ({
            id: 3,
            qualityReviewStatus: 'approved',
            fulfillmentStatus: 'customer_accepted',
            finalPayoutReviewEligible: true,
            artisanPayout: {
              status: 'requested',
              milestones: [{ id: 7, kind: 'final', status: 'planned' }],
            },
          })),
        },
        dispute: { count: jest.fn(async () => 1) },
      } as never,
      { assertCapability: jest.fn(async () => undefined) } as never,
    );
    await expect(
      svc.markMilestoneEligible(
        { sub: 1, email: 'a@x.com', role: 'admin' },
        3,
        7,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FINAL_MILESTONE_NOT_ELIGIBLE' }),
    });
  });

  it('reconciles a verified initial transfer idempotently', async () => {
    const transfer = {
      id: 1,
      milestoneId: null,
      amount: 3000,
      currency: 'NGN',
      status: 'verified',
      isSimulated: true,
    };
    const initial = { id: 4, kind: 'initial', approvedAmount: 3000, currency: 'NGN' };
    const prisma = {
      orderArtisanPayout: { findUnique: jest.fn(async () => ({ id: 2, order: { isTestOrder: true }, milestones: [initial], transfers: [transfer] })) },
      orderArtisanPayoutTransfer: { update: jest.fn(async () => ({})) },
      orderArtisanPayoutMilestone: { update: jest.fn(async () => ({})) },
      orderArtisanPayoutEvent: { create: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
    };
    const capabilities = { assertCapability: jest.fn(async () => undefined) };
    const svc = new OrderMilestoneService(prisma as never, capabilities as never);
    const actor = { sub: 95, email: 'approver@test.local', role: 'admin' as const };
    await expect(svc.reconcileInitialTransfer(actor, 1, 1)).resolves.toMatchObject({
      reconciled: true,
      alreadyReconciled: false,
      milestoneId: 4,
    });
    transfer.milestoneId = 4;
    await expect(svc.reconcileInitialTransfer(actor, 1, 1)).resolves.toMatchObject({
      reconciled: true,
      alreadyReconciled: true,
    });
    expect(prisma.orderArtisanPayoutEvent.create).toHaveBeenCalledTimes(1);
  });

  it('rejects a mismatched historical transfer', async () => {
    const svc = new OrderMilestoneService({
      orderArtisanPayout: {
        findUnique: jest.fn(async () => ({
          id: 2,
          order: { isTestOrder: true },
          milestones: [{ id: 4, kind: 'initial', approvedAmount: 3000, currency: 'NGN' }],
          transfers: [{ id: 1, milestoneId: null, amount: 2500, currency: 'NGN', status: 'verified', isSimulated: true }],
        })),
      },
    } as never, { assertCapability: jest.fn(async () => undefined) } as never);
    await expect(svc.reconcileInitialTransfer(
      { sub: 95, email: 'approver@test.local', role: 'admin' },
      1,
      1,
    )).rejects.toMatchObject({ response: expect.objectContaining({ code: 'TRANSFER_MILESTONE_MISMATCH' }) });
  });
});
