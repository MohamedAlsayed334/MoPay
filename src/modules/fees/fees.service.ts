import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  assertNonNegativeMoney,
  assertPositiveMoney,
  centsToMoney,
  divRoundHalfUp,
  moneyToCents,
} from './fee-money';
import { FeeRule, FeeRuleType } from './fee-rule.entity';
import { FeeContext } from './strategies/fee-rule.strategy';
import { createFeeRuleStrategyRegistry } from './strategies/fee-strategy-registry';

export interface CalculateFeeParams {
  category?: string;
  billerServiceId?: string;
  amount: string;
  at?: Date;
}

@Injectable()
export class FeesService {
  private readonly strategies = createFeeRuleStrategyRegistry();

  constructor(
    @InjectRepository(FeeRule)
    private readonly feeRules: Repository<FeeRule>,
  ) {}

  /**
   * Fee for a bill amount (US-16). Resolution order:
   * 1. An active PROMOTION for this exact biller_service_id whose
   *    [promotion_start, promotion_end] window (inclusive) contains
   *    `at` (default now) makes the fee 0.00 for that biller only.
   * 2. Otherwise the active non-promotion rule for the category
   *    (or, when no category is given, for the biller_service_id).
   * No matching active rule is a clear NotFound error.
   */
  async calculateFee(params: CalculateFeeParams): Promise<string> {
    const amount = assertPositiveMoney(params.amount);
    const at = params.at ?? new Date();
    const context: FeeContext = {
      amountCents: moneyToCents(amount),
      at,
      billerServiceId: params.billerServiceId,
      category: params.category,
    };

    // Created order (then id) makes the choice deterministic when more than
    // one active rule matches.
    const active = (
      await this.feeRules.find({
        where: { active: true },
        order: { createdAt: 'ASC', id: 'ASC' },
      })
    ).filter((rule) => rule.active);

    // Promotions are checked first so a waived biller never pays the
    // category fee. The strategy decides biller/window applicability.
    if (params.billerServiceId) {
      const promotionStrategy = this.strategies.get(FeeRuleType.PROMOTION);
      for (const rule of active) {
        if (rule.ruleType !== FeeRuleType.PROMOTION) continue;
        const fee = promotionStrategy.calculate(rule, context);
        if (fee !== null) return centsToMoney(fee);
      }
    }

    const rule = params.category
      ? active.find(
          (candidate) =>
            candidate.category === params.category &&
            candidate.ruleType !== FeeRuleType.PROMOTION,
        )
      : params.billerServiceId
        ? active.find(
            (candidate) =>
              candidate.billerServiceId === params.billerServiceId &&
              candidate.ruleType !== FeeRuleType.PROMOTION,
          )
        : undefined;

    if (!rule) {
      const what = params.category
        ? `category "${params.category}"`
        : params.billerServiceId
          ? `billerServiceId "${params.billerServiceId}"`
          : 'the given parameters';
      throw new NotFoundException(`No active fee rule found for ${what}`);
    }

    const fee = this.strategies.get(rule.ruleType).calculate(rule, context);
    if (fee === null) {
      throw new BadRequestException(`Fee rule ${rule.id} does not apply to this request`);
    }
    return centsToMoney(fee);
  }

  /** Agent commission: 40% of the fee actually charged, half-up 2dp (D-7, D-15). */
  calculateCommission(fee: string): string {
    const feeCents = moneyToCents(assertNonNegativeMoney(fee));
    return centsToMoney(divRoundHalfUp(feeCents * 40n, 100n));
  }
}
