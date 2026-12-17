import { FraudRejectionReason, FraudRuleContext } from '../fraud.types';
import { AbstractFraudRule } from './fraud-rule';

/** First rule: any active AUTO or MANUAL block refuses the payment. */
export class BlockedAccountRule extends AbstractFraudRule {
  protected async evaluate(
    context: FraudRuleContext,
  ): Promise<FraudRejectionReason | null> {
    return context.hasActiveBlock ? 'ACCOUNT_BLOCKED' : null;
  }
}
