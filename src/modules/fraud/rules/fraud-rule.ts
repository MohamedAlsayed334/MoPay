import {
  FraudDecision,
  FraudRejectionReason,
  FraudRuleContext,
} from '../fraud.types';

/**
 * Chain of Responsibility: each rule checks one condition. A rule that
 * fails returns the rejection reason; a rule that passes hands the same
 * context to the next rule. The last rule passing means "allowed".
 */
export interface FraudRule {
  setNext(rule: FraudRule): FraudRule;
  handle(context: FraudRuleContext): Promise<FraudDecision>;
}

export abstract class AbstractFraudRule implements FraudRule {
  private nextRule: FraudRule | null = null;

  setNext(rule: FraudRule): FraudRule {
    this.nextRule = rule;
    return rule;
  }

  async handle(context: FraudRuleContext): Promise<FraudDecision> {
    const reason = await this.evaluate(context);
    if (reason) {
      return { allowed: false, reason };
    }
    return this.nextRule ? this.nextRule.handle(context) : { allowed: true };
  }

  /** Returns a rejection reason when the rule fails, or null to pass. */
  protected abstract evaluate(
    context: FraudRuleContext,
  ): Promise<FraudRejectionReason | null>;
}
