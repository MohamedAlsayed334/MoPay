import { BadRequestException } from '@nestjs/common';
import { FeeRule, FeeRuleType } from '../fee-rule.entity';
import { moneyToCents, normalizeMoney } from '../fee-money';
import { FeeRuleStrategy } from './fee-rule.strategy';

/** FIXED: the configured fee, regardless of the bill amount. */
export class FixedFeeStrategy implements FeeRuleStrategy {
  readonly ruleType = FeeRuleType.FIXED;

  calculate(rule: FeeRule): bigint {
    if (rule.fixedFee === null) {
      throw new BadRequestException(`Fee rule ${rule.id} is missing fixed_fee`);
    }
    return moneyToCents(normalizeMoney(rule.fixedFee));
  }
}
