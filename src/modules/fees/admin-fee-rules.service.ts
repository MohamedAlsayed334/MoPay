import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import { assertNonNegativeMoney } from '../platform/money/money';
import { isUuid } from '../platform/validation/uuid';
import { FeeRule, FeeRuleType } from './fee-rule.entity';

export interface FeeRuleUpdateInput {
  fixedFee?: unknown;
  percent?: unknown;
  minFee?: unknown;
  tierThreshold?: unknown;
  tierFeeBelow?: unknown;
  tierFeeAbove?: unknown;
  promotionStart?: unknown;
  promotionEnd?: unknown;
  active?: unknown;
}

type MoneyField =
  | 'fixedFee'
  | 'percent'
  | 'minFee'
  | 'tierThreshold'
  | 'tierFeeBelow'
  | 'tierFeeAbove';

const MONEY_FIELDS: MoneyField[] = [
  'fixedFee',
  'percent',
  'minFee',
  'tierThreshold',
  'tierFeeBelow',
  'tierFeeAbove',
];

function assertRuleValid(rule: FeeRule): void {
  switch (rule.ruleType) {
    case FeeRuleType.FIXED:
      if (rule.fixedFee === null) {
        throw new BadRequestException('FIXED fee rule requires fixedFee');
      }
      break;
    case FeeRuleType.PERCENT:
      if (rule.percent === null) {
        throw new BadRequestException('PERCENT fee rule requires percent');
      }
      break;
    case FeeRuleType.TIERED:
      if (
        rule.tierThreshold === null ||
        rule.tierFeeBelow === null ||
        rule.tierFeeAbove === null
      ) {
        throw new BadRequestException(
          'TIERED fee rule requires tierThreshold, tierFeeBelow and tierFeeAbove',
        );
      }
      break;
    case FeeRuleType.PROMOTION:
      if (!rule.promotionStart || !rule.promotionEnd) {
        throw new BadRequestException(
          'PROMOTION fee rule requires promotionStart and promotionEnd',
        );
      }
      if (
        new Date(rule.promotionStart).getTime() >
        new Date(rule.promotionEnd).getTime()
      ) {
        throw new BadRequestException(
          'promotionStart must not be after promotionEnd',
        );
      }
      break;
  }
}

function parseNullableDate(value: unknown, field: string): Date | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new BadRequestException(`${field} must be an ISO date string or null`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`${field} must be a valid date`);
  }
  return date;
}

@Injectable()
export class FeeRulesAdminService {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
  ) {}

  /**
   * US-24/NFR-8: update an existing fee rule and audit old + new values in
   * the same transaction. FeesService reads fee_rules on each call, so the
   * next fee uses the new value with no restart.
   */
  async updateRule(
    ruleId: string,
    input: FeeRuleUpdateInput,
    actorUserId: string | null,
  ): Promise<FeeRule> {
    if (!isUuid(ruleId)) {
      throw new NotFoundException('Fee rule not found');
    }

    const changes: Partial<FeeRule> = {};
    for (const field of MONEY_FIELDS) {
      const raw = input[field];
      if (raw === undefined) continue;
      if (raw === null) {
        changes[field] = null;
      } else if (typeof raw === 'string') {
        changes[field] = assertNonNegativeMoney(raw);
      } else {
        throw new BadRequestException(`${field} must be a money string or null`);
      }
    }

    if (input.promotionStart !== undefined) {
      changes.promotionStart = parseNullableDate(
        input.promotionStart,
        'promotionStart',
      );
    }
    if (input.promotionEnd !== undefined) {
      changes.promotionEnd = parseNullableDate(
        input.promotionEnd,
        'promotionEnd',
      );
    }
    if (input.active !== undefined) {
      if (typeof input.active !== 'boolean') {
        throw new BadRequestException('active must be a boolean');
      }
      changes.active = input.active;
    }

    const fields = Object.keys(changes) as (keyof FeeRule)[];
    if (fields.length === 0) {
      throw new BadRequestException('At least one editable field is required');
    }

    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(FeeRule);
      const rule = await repo.findOne({
        where: { id: ruleId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rule) {
        throw new NotFoundException('Fee rule not found');
      }

      const oldValues: Record<string, unknown> = {};
      for (const field of fields) {
        oldValues[field] = rule[field];
      }
      Object.assign(rule, changes);
      assertRuleValid(rule);
      await repo.save(rule);

      const newValues: Record<string, unknown> = {};
      for (const field of fields) {
        newValues[field] = rule[field];
      }

      await this.audit.record(manager, {
        actorUserId,
        action: 'FEE_RULE_UPDATED',
        entityType: 'FeeRule',
        entityId: rule.id,
        reason: 'admin fee rule update (US-24)',
        details: { ruleId: rule.id, oldValues, newValues },
      });

      return rule;
    });
  }
}
