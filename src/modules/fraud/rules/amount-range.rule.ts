import { FraudRejectionReason, FraudRuleContext } from '../fraud.types';
import { AbstractFraudRule } from './fraud-rule';

/** Second rule: bill amount must be within [min_amount, max_amount]. */
export class AmountRangeRule extends AbstractFraudRule {
  protected async evaluate(
    context: FraudRuleContext,
  ): Promise<FraudRejectionReason | null> {
    const { amountCents, limits } = context;
    if (
      amountCents < limits.minAmountCents ||
      amountCents > limits.maxAmountCents
    ) {
      return 'AMOUNT_OUT_OF_RANGE';
    }
    return null;
  }
}
