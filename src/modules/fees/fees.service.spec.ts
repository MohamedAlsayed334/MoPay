import { FeeRule, FeeRuleType } from './fee-rule.entity';
import { FeesService } from './fees.service';

const BILLER_A = '11111111-1111-1111-1111-111111111111';
const BILLER_B = '22222222-2222-2222-2222-222222222222';
const PROMO_START = new Date('2026-01-01T00:00:00.000Z');
const PROMO_END = new Date('2026-01-31T23:59:59.000Z');
const INSIDE = new Date('2026-01-15T12:00:00.000Z');

function makeRule(overrides: Partial<FeeRule>): FeeRule {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    billerServiceId: null,
    category: null,
    ruleType: FeeRuleType.FIXED,
    fixedFee: null,
    percent: null,
    minFee: null,
    tierThreshold: null,
    tierFeeBelow: null,
    tierFeeAbove: null,
    promotionStart: null,
    promotionEnd: null,
    active: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as FeeRule;
}

function seededRules(): FeeRule[] {
  return [
    makeRule({ category: 'ELECTRICITY', ruleType: FeeRuleType.FIXED, fixedFee: '2.50' }),
    makeRule({ category: 'WATER', ruleType: FeeRuleType.FIXED, fixedFee: '2.50' }),
    makeRule({ category: 'MOBILE', ruleType: FeeRuleType.PERCENT, percent: '1.50', minFee: '1.00' }),
    makeRule({
      category: 'INTERNET',
      ruleType: FeeRuleType.TIERED,
      tierThreshold: '200.00',
      tierFeeBelow: '2.00',
      tierFeeAbove: '4.00',
    }),
  ];
}

function promotionRule(): FeeRule {
  return makeRule({
    billerServiceId: BILLER_A,
    category: 'MOBILE',
    ruleType: FeeRuleType.PROMOTION,
    promotionStart: PROMO_START,
    promotionEnd: PROMO_END,
  });
}

function serviceWith(rules: FeeRule[]): FeesService {
  const repo = { find: jest.fn().mockResolvedValue(rules) };
  return new FeesService(repo as never);
}

describe('FeesService.calculateFee (US-16)', () => {
  it('electricity is a fixed 2.50 for any amount', async () => {
    const service = serviceWith(seededRules());
    await expect(service.calculateFee({ category: 'ELECTRICITY', amount: '10.00' })).resolves.toBe('2.50');
    await expect(service.calculateFee({ category: 'ELECTRICITY', amount: '9999.99' })).resolves.toBe('2.50');
  });

  it('water is a fixed 2.50 for any amount', async () => {
    const service = serviceWith(seededRules());
    await expect(service.calculateFee({ category: 'WATER', amount: '1.00' })).resolves.toBe('2.50');
    await expect(service.calculateFee({ category: 'WATER', amount: '500.00' })).resolves.toBe('2.50');
  });

  it('mobile is 1.5 percent with a 1.00 minimum (100.00 -> 1.50, 20.00 -> 1.00)', async () => {
    const service = serviceWith(seededRules());
    await expect(service.calculateFee({ category: 'MOBILE', amount: '100.00' })).resolves.toBe('1.50');
    await expect(service.calculateFee({ category: 'MOBILE', amount: '20.00' })).resolves.toBe('1.00');
  });

  it('mobile percent fee rounds half-up to 2dp before the minimum applies', async () => {
    const service = serviceWith([
      makeRule({ category: 'MOBILE', ruleType: FeeRuleType.PERCENT, percent: '2.25' }),
    ]);
    await expect(service.calculateFee({ category: 'MOBILE', amount: '10.00' })).resolves.toBe('0.23');
  });

  it('internet at 200.00 is 2.00 and above it (200.01) is 4.00', async () => {
    const service = serviceWith(seededRules());
    await expect(service.calculateFee({ category: 'INTERNET', amount: '200.00' })).resolves.toBe('2.00');
    await expect(service.calculateFee({ category: 'INTERNET', amount: '200.01' })).resolves.toBe('4.00');
    await expect(service.calculateFee({ category: 'INTERNET', amount: '50.00' })).resolves.toBe('2.00');
  });

  it('an active promotion inside its window returns 0.00 for that biller only', async () => {
    const service = serviceWith([...seededRules(), promotionRule()]);
    await expect(
      service.calculateFee({ category: 'MOBILE', billerServiceId: BILLER_A, amount: '100.00', at: INSIDE }),
    ).resolves.toBe('0.00');
    await expect(
      service.calculateFee({ category: 'MOBILE', billerServiceId: BILLER_B, amount: '100.00', at: INSIDE }),
    ).resolves.toBe('1.50');
    await expect(service.calculateFee({ category: 'MOBILE', amount: '100.00', at: INSIDE })).resolves.toBe('1.50');
  });

  it('promotion boundaries are inclusive and outside the window the normal fee applies', async () => {
    const service = serviceWith([...seededRules(), promotionRule()]);
    const base = { category: 'MOBILE', billerServiceId: BILLER_A, amount: '100.00' };
    await expect(service.calculateFee({ ...base, at: PROMO_START })).resolves.toBe('0.00');
    await expect(service.calculateFee({ ...base, at: PROMO_END })).resolves.toBe('0.00');
    await expect(service.calculateFee({ ...base, at: new Date('2026-02-01T00:00:00.000Z') })).resolves.toBe('1.50');
    await expect(service.calculateFee({ ...base, at: new Date('2025-12-31T23:59:59.000Z') })).resolves.toBe('1.50');
  });

  it('an inactive promotion is ignored', async () => {
    const service = serviceWith([...seededRules(), { ...promotionRule(), active: false }]);
    await expect(
      service.calculateFee({ category: 'MOBILE', billerServiceId: BILLER_A, amount: '100.00', at: INSIDE }),
    ).resolves.toBe('1.50');
  });

  it('throws a clear error when no active rule matches', async () => {
    const service = serviceWith(seededRules());
    await expect(service.calculateFee({ category: 'GAS', amount: '100.00' })).rejects.toThrow(/No active fee rule/);
    await expect(service.calculateFee({ amount: '100.00' })).rejects.toThrow(/No active fee rule/);
  });

  it('rejects amounts that are not positive valid money', async () => {
    const service = serviceWith(seededRules());
    for (const amount of ['0.00', '-5.00', 'abc', '1.234', '']) {
      await expect(service.calculateFee({ category: 'ELECTRICITY', amount })).rejects.toThrow();
    }
  });
});

describe('FeesService.calculateCommission (D-7, D-15)', () => {
  const service = serviceWith(seededRules());

  it('is 40% of the fee, half-up to 2dp', () => {
    expect(service.calculateCommission('2.50')).toBe('1.00');
    expect(service.calculateCommission('2.26')).toBe('0.90');
    expect(service.calculateCommission('0.00')).toBe('0.00');
    expect(service.calculateCommission('1.25')).toBe('0.50');
    expect(service.calculateCommission('0.02')).toBe('0.01');
  });

  it('rejects a negative or invalid fee', () => {
    expect(() => service.calculateCommission('-1.00')).toThrow();
    expect(() => service.calculateCommission('abc')).toThrow();
    expect(() => service.calculateCommission('1.234')).toThrow();
  });
});
