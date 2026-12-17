import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  assertNonNegativeMoney,
  assertPositiveMoney,
  centsToMoney,
  divRoundHalfUp,
  moneyToCents,
  normalizeMoney,
  percentOfCents,
} from './fee-money';
import { FeeRule, FeeRuleType } from './fee-rule.entity';

export interface CalculateFeeParams {
  category?: string;
  billerServiceId?: string;
  amount: string;
  at?: Date;
}

@Injectable()
export class FeesService {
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
    const amountCents = moneyToCents(amount);
    const at = params.at ?? new Date();

    const rules = await this.feeRules.find({ where: { active: true } });
    const active = rules.filter((rule) => rule.active);

    if (params.billerServiceId) {
      const promotion = active.find(
        (rule) =>
          rule.ruleType === FeeRuleType.PROMOTION &&
          rule.billerServiceId === params.billerServiceId &&
          this.isWithinPromotionWindow(rule, at),
      );
      if (promotion) {
        return '0.00';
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

    switch (rule.ruleType) {
      case FeeRuleType.FIXED: {
        if (rule.fixedFee === null) {
          throw new BadRequestException(`Fee rule ${rule.id} is missing fixed_fee`);
        }
        return normalizeMoney(rule.fixedFee);
      }
      case FeeRuleType.PERCENT: {
        if (rule.percent === null) {
          throw new BadRequestException(`Fee rule ${rule.id} is missing percent`);
        }
        const computed = percentOfCents(amountCents, rule.percent);
        const minimum = rule.minFee === null ? 0n : moneyToCents(rule.minFee);
        return centsToMoney(computed > minimum ? computed : minimum);
      }
      case FeeRuleType.TIERED: {
        if (
          rule.tierThreshold === null ||
          rule.tierFeeBelow === null ||
          rule.tierFeeAbove === null
        ) {
          throw new BadRequestException(`Fee rule ${rule.id} is missing tier fields`);
        }
        const thresholdCents = moneyToCents(rule.tierThreshold);
        return normalizeMoney(
          amountCents <= thresholdCents ? rule.tierFeeBelow : rule.tierFeeAbove,
        );
      }
      case FeeRuleType.PROMOTION:
        // Promotions are resolved above before falling through; reaching
        // here means the window check already decided not to apply.
        return '0.00';
      default:
        throw new BadRequestException(`Unsupported fee rule type "${String(rule.ruleType)}"`);
    }
  }

  /** Agent commission: 40% of the fee actually charged, half-up 2dp (D-7, D-15). */
  calculateCommission(fee: string): string {
    const feeCents = moneyToCents(assertNonNegativeMoney(fee));
    return centsToMoney(divRoundHalfUp(feeCents * 40n, 100n));
  }

  private isWithinPromotionWindow(rule: FeeRule, at: Date): boolean {
    const start = rule.promotionStart ? new Date(rule.promotionStart).getTime() : null;
    const end = rule.promotionEnd ? new Date(rule.promotionEnd).getTime() : null;
    const atMs = at.getTime();
    if (start !== null && atMs < start) return false;
    if (end !== null && atMs > end) return false;
    return true;
  }
}
