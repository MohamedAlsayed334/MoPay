import { FraudRuleContext } from '../fraud.types';
import { AmountRangeRule } from './amount-range.rule';
import { BlockedAccountRule } from './blocked-account.rule';
import { DailyLimitRule } from './daily-limit.rule';
import { buildFraudChain } from './fraud-rule-chain';
import { VelocityRule } from './velocity.rule';

function makeContext(
  overrides: Partial<FraudRuleContext> = {},
): FraudRuleContext & { recordAutoBlock: jest.Mock } {
  return {
    amountCents: 35000n,
    hasActiveBlock: false,
    usedTodayCents: 0n,
    priorAttempts: 0,
    limits: {
      minAmountCents: 500n,
      maxAmountCents: 1000000n,
      dailyLimitCents: 500000n,
      velocityMaxAttempts: 5,
      velocityWindowSeconds: 60,
      velocityBlockSeconds: 600,
    },
    ...overrides,
    recordAutoBlock: jest.fn().mockResolvedValue(undefined),
  };
}

describe('fraud rule chain (T11, Chain of Responsibility)', () => {
  it('BlockedAccountRule rejects with ACCOUNT_BLOCKED only when a block is active', async () => {
    const rule = new BlockedAccountRule();
    await expect(rule.handle(makeContext({ hasActiveBlock: true }))).resolves.toEqual({
      allowed: false,
      reason: 'ACCOUNT_BLOCKED',
    });
    await expect(rule.handle(makeContext())).resolves.toEqual({ allowed: true });
  });

  it('AmountRangeRule applies the 5.00-10,000.00 range inclusively', async () => {
    const rule = new AmountRangeRule();
    for (const amountCents of [499n, 1000001n]) {
      await expect(rule.handle(makeContext({ amountCents }))).resolves.toEqual({
        allowed: false,
        reason: 'AMOUNT_OUT_OF_RANGE',
      });
    }
    for (const amountCents of [500n, 1000000n]) {
      await expect(rule.handle(makeContext({ amountCents }))).resolves.toEqual({
        allowed: true,
      });
    }
  });

  it('DailyLimitRule allows reaching the limit exactly and rejects exceeding it', async () => {
    const rule = new DailyLimitRule();
    await expect(
      rule.handle(makeContext({ usedTodayCents: 480000n, amountCents: 20000n })),
    ).resolves.toEqual({ allowed: true });
    await expect(
      rule.handle(makeContext({ usedTodayCents: 480000n, amountCents: 30000n })),
    ).resolves.toEqual({ allowed: false, reason: 'DAILY_LIMIT_EXCEEDED' });
  });

  it('VelocityRule rejects the 6th attempt when max is 5 and records the AUTO block once', async () => {
    const rule = new VelocityRule();
    const context = makeContext({ priorAttempts: 5 });
    await expect(rule.handle(context)).resolves.toEqual({
      allowed: false,
      reason: 'VELOCITY_LIMIT_EXCEEDED',
    });
    expect(context.recordAutoBlock).toHaveBeenCalledTimes(1);

    const below = makeContext({ priorAttempts: 4 });
    await expect(rule.handle(below)).resolves.toEqual({ allowed: true });
    expect(below.recordAutoBlock).not.toHaveBeenCalled();
  });

  it('VelocityRule is off when the agent setting is 0 (D-8)', async () => {
    const rule = new VelocityRule();
    const context = makeContext({ priorAttempts: 99 });
    context.limits.velocityMaxAttempts = 0;
    await expect(rule.handle(context)).resolves.toEqual({ allowed: true });
    expect(context.recordAutoBlock).not.toHaveBeenCalled();
  });

  it('chain order is blocked account -> amount range -> daily limit -> velocity', async () => {
    const chain = buildFraudChain();

    const blockedAndInvalid = makeContext({
      hasActiveBlock: true,
      amountCents: 1n,
      usedTodayCents: 500000n,
      priorAttempts: 5,
    });
    await expect(chain.handle(blockedAndInvalid)).resolves.toEqual({
      allowed: false,
      reason: 'ACCOUNT_BLOCKED',
    });

    const rangeAndLimit = makeContext({
      amountCents: 1n,
      usedTodayCents: 500000n,
      priorAttempts: 5,
    });
    await expect(chain.handle(rangeAndLimit)).resolves.toEqual({
      allowed: false,
      reason: 'AMOUNT_OUT_OF_RANGE',
    });

    const limitAndVelocity = makeContext({
      usedTodayCents: 500000n,
      priorAttempts: 5,
    });
    await expect(chain.handle(limitAndVelocity)).resolves.toEqual({
      allowed: false,
      reason: 'DAILY_LIMIT_EXCEEDED',
    });
    expect(limitAndVelocity.recordAutoBlock).not.toHaveBeenCalled();

    const velocity = makeContext({ priorAttempts: 5 });
    await expect(chain.handle(velocity)).resolves.toEqual({
      allowed: false,
      reason: 'VELOCITY_LIMIT_EXCEEDED',
    });
    expect(velocity.recordAutoBlock).toHaveBeenCalledTimes(1);

    await expect(chain.handle(makeContext())).resolves.toEqual({ allowed: true });
  });
});
