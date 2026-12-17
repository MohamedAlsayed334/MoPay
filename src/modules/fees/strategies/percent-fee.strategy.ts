import { BadRequestException } from '@nestjs/common';
import { FeeRule, FeeRuleType } from '../fee-rule.entity';
import { moneyToCents, percentOfCents } from '../fee-money';
import { FeeContext, FeeRuleStrategy } from './fee-rule.strategy';

/** PERCENT: percent of the bill rounded half-up, then floored at the minimum. */
export class PercentFeeStrategy implements FeeRuleStrategy {
  readonly ruleType = FeeRuleType.PERCENT;

  calculate(rule: FeeRule, context: FeeContext): bigint {
    if (rule.percent === null) {
      throw new BadRequestException(`Fee rule ${rule.id} is missing percent`);
    }
    const percentFee = percentOfCents(context.amountCents, rule.percent);
    const minimum = rule.minFee === null ? 0n : moneyToCents(rule.minFee);
    return percentFee > minimum ? percentFee : minimum;
  }
}
