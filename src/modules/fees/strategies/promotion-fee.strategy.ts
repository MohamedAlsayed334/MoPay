import { FeeRule, FeeRuleType } from '../fee-rule.entity';
import { FeeContext, FeeRuleStrategy } from './fee-rule.strategy';

/**
 * PROMOTION: waives the fee (0n) only for the exact biller inside the
 * inclusive [start, end] window. Returns null when it does not apply so
 * the caller falls through to the category rule.
 */
export class PromotionFeeStrategy implements FeeRuleStrategy {
  readonly ruleType = FeeRuleType.PROMOTION;

  calculate(rule: FeeRule, context: FeeContext): bigint | null {
    if (!context.billerServiceId || rule.billerServiceId !== context.billerServiceId) {
      return null;
    }
    // A promotion needs both dates; a half-configured row must not waive the
    // fee forever.
    if (!rule.promotionStart || !rule.promotionEnd) {
      return null;
    }
    const start = new Date(rule.promotionStart).getTime();
    const end = new Date(rule.promotionEnd).getTime();
    const at = context.at.getTime();
    if (at < start || at > end) return null;
    return 0n;
  }
}
