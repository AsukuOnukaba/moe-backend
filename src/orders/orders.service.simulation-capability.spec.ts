import { ConfigService } from '@nestjs/config';
import { OrdersService } from './orders.service';

function service(configValues: Record<string, string>, fixture: unknown) {
  const instance = Object.create(OrdersService.prototype) as OrdersService & {
    config: ConfigService;
    prisma: { user: { findFirst: jest.Mock } };
  };
  instance.config = {
    get: (key: string) => configValues[key],
  } as unknown as ConfigService;
  instance.prisma = {
    user: { findFirst: jest.fn().mockResolvedValue(fixture) },
  };
  return instance;
}

const enabled = {
  APP_ENV: 'production',
  NODE_ENV: 'production',
  TEST_ORDER_SIMULATION_ENABLED: 'true',
  HOSTED_TEST_ORDER_DEMO_ENABLED: 'true',
  HOSTED_TEST_ORDER_CUSTOMER_IDS: '170',
  TEST_ORDER_SIMULATION_DATABASE_NAMES: 'moe_dev',
  DATABASE_URL: 'postgresql://localhost:5432/moe_dev',
  PAYMENT_MODE: 'test',
  PAYMENT_LIVE_ENABLED: 'false',
};

describe('OrdersService.simulationCapability', () => {
  it('returns eligible only for an allowlisted active test customer', async () => {
    const result = await service(enabled, { id: 170 }).simulationCapability({
      sub: 170,
      email: 'customer@test.local',
      role: 'customer',
    });

    expect(result).toEqual({ eligible: true, paymentMethod: 'simulated' });
  });

  it('returns ineligible for a non-allowlisted customer', async () => {
    const result = await service(enabled, { id: 171 }).simulationCapability({
      sub: 171,
      email: 'customer@test.local',
      role: 'customer',
    });

    expect(result).toEqual({ eligible: false });
    expect((result as { paymentMethod?: string }).paymentMethod).toBeUndefined();
  });

  it('returns ineligible when the fixture is absent or simulation is disabled', async () => {
    const absent = await service(enabled, null).simulationCapability({
      sub: 170,
      email: 'customer@test.local',
      role: 'customer',
    });
    const disabled = await service(
      { ...enabled, HOSTED_TEST_ORDER_DEMO_ENABLED: 'false' },
      { id: 170 },
    ).simulationCapability({
      sub: 170,
      email: 'customer@test.local',
      role: 'customer',
    });

    expect(absent).toEqual({ eligible: false });
    expect(disabled).toEqual({ eligible: false });
  });

  it('fails closed for a missing or non-customer token payload', async () => {
    const instance = service(enabled, { id: 170 });

    await expect(instance.simulationCapability(undefined)).resolves.toEqual({
      eligible: false,
    });
    await expect(
      instance.simulationCapability({
        sub: 1,
        email: 'admin@test.local',
        role: 'admin',
      }),
    ).resolves.toEqual({ eligible: false });
  });
});
