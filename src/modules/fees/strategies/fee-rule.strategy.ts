import { FeeRule, FeeRuleType } from '../fee-rule.entity';

/** Everything a rule-type strategy needs to compute a fee, in cents. */
export interface FeeContext {
  amountCents: bigint;
  at: Date;
  billerServiceId?: string;
  category?: string;
}

/**
 * One strategy per rule type. `calculate` returns the fee in cents, or
 * `null` when the rule does not apply to this request (only PROMOTION can
 * be inapplicable, when its biller or window does not match). `null` is
 * deliberate: a waived fee is a real `0n`, not "no match".
 */
export interface FeeRuleStrategy {
  readonly ruleType: FeeRuleType;
  calculate(rule: FeeRule, context: FeeContext): bigint | null;
}
