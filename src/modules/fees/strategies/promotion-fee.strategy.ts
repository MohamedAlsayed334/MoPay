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
    const start = rule.promotionStart ? new Date(rule.promotionStart).getTime() : null;
    const end = rule.promotionEnd ? new Date(rule.promotionEnd).getTime() : null;
    const at = context.at.getTime();
    if (start !== null && at < start) return null;
    if (end !== null && at > end) return null;
    return 0n;
  }
}
