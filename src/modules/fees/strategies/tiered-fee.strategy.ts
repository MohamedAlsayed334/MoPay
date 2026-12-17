import { BadRequestException } from '@nestjs/common';
import { FeeRule, FeeRuleType } from '../fee-rule.entity';
import { moneyToCents, normalizeMoney } from '../fee-money';
import { FeeContext, FeeRuleStrategy } from './fee-rule.strategy';

/** TIERED: below-or-equal threshold pays the lower fee, above pays the higher. */
export class TieredFeeStrategy implements FeeRuleStrategy {
  readonly ruleType = FeeRuleType.TIERED;

  calculate(rule: FeeRule, context: FeeContext): bigint {
    if (
      rule.tierThreshold === null ||
      rule.tierFeeBelow === null ||
      rule.tierFeeAbove === null
    ) {
      throw new BadRequestException(`Fee rule ${rule.id} is missing tier fields`);
    }
    const threshold = moneyToCents(rule.tierThreshold);
    return moneyToCents(
      normalizeMoney(context.amountCents <= threshold ? rule.tierFeeBelow : rule.tierFeeAbove),
    );
  }
}
