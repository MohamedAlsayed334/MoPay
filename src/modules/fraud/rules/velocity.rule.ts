import { FraudRejectionReason, FraudRuleContext } from '../fraud.types';
import { AbstractFraudRule } from './fraud-rule';

/**
 * Last rule: too many attempts in the velocity window rejects the payment
 * and auto-blocks the account for the configured duration (D-4, D-5).
 */
export class VelocityRule extends AbstractFraudRule {
  protected async evaluate(
    context: FraudRuleContext,
  ): Promise<FraudRejectionReason | null> {
    const maxAttempts = context.limits.velocityMaxAttempts;
    if (maxAttempts <= 0 || context.priorAttempts < maxAttempts) {
      return null;
    }
    await context.recordAutoBlock();
    return 'VELOCITY_LIMIT_EXCEEDED';
  }
}
