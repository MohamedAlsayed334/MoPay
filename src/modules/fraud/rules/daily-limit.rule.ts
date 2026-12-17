import { FraudRejectionReason, FraudRuleContext } from '../fraud.types';
import { AbstractFraudRule } from './fraud-rule';

/** Third rule: today's counted bill total + this amount must not exceed the limit. */
export class DailyLimitRule extends AbstractFraudRule {
  protected async evaluate(
    context: FraudRuleContext,
  ): Promise<FraudRejectionReason | null> {
    const projected = context.usedTodayCents + context.amountCents;
    return projected > context.limits.dailyLimitCents
      ? 'DAILY_LIMIT_EXCEEDED'
      : null;
  }
}
