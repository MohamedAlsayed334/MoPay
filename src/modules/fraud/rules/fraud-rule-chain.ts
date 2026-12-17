import { AmountRangeRule } from './amount-range.rule';
import { BlockedAccountRule } from './blocked-account.rule';
import { DailyLimitRule } from './daily-limit.rule';
import { FraudRule } from './fraud-rule';
import { VelocityRule } from './velocity.rule';

/** Order matters: blocked account, amount range, daily limit, velocity. */
export function buildFraudChain(): FraudRule {
  const blockedAccount = new BlockedAccountRule();
  blockedAccount
    .setNext(new AmountRangeRule())
    .setNext(new DailyLimitRule())
    .setNext(new VelocityRule());
  return blockedAccount;
}
