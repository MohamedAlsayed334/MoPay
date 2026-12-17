import { BadRequestException } from '@nestjs/common';
import { FeeRuleType } from '../fee-rule.entity';
import { FixedFeeStrategy } from './fixed-fee.strategy';
import { PercentFeeStrategy } from './percent-fee.strategy';
import { PromotionFeeStrategy } from './promotion-fee.strategy';
import { FeeRuleStrategy } from './fee-rule.strategy';
import { TieredFeeStrategy } from './tiered-fee.strategy';

/** Selects the calculation strategy by rule type, replacing the switch. */
export class FeeRuleStrategyRegistry {
  private readonly strategies = new Map<FeeRuleType, FeeRuleStrategy>();

  constructor(strategies: FeeRuleStrategy[]) {
    for (const strategy of strategies) {
      this.strategies.set(strategy.ruleType, strategy);
    }
  }

  get(ruleType: FeeRuleType): FeeRuleStrategy {
    const strategy = this.strategies.get(ruleType);
    if (!strategy) {
      throw new BadRequestException(`Unsupported fee rule type "${String(ruleType)}"`);
    }
    return strategy;
  }
}

/** Stateless strategies need no Nest DI; this keeps FeesService's ctor stable. */
export function createFeeRuleStrategyRegistry(): FeeRuleStrategyRegistry {
  return new FeeRuleStrategyRegistry([
    new FixedFeeStrategy(),
    new PercentFeeStrategy(),
    new TieredFeeStrategy(),
    new PromotionFeeStrategy(),
  ]);
}
