import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import {
  FraudHistoryPort,
} from '../fraud/fraud-history.port';
import { normalizeMoney } from '../platform/money/money';
import { Payment, PaymentState } from './payment.entity';

/** D-1: in-flight and completed bill amounts count toward the daily limit. */
const DAILY_COUNTED_STATES = [
  PaymentState.FundsHeld,
  PaymentState.SentToBiller,
  PaymentState.Unknown,
  PaymentState.Completed,
];

/**
 * Payment Processing side of the Fraud Checks history port (ADR-0003):
 * Fraud Checks reads these counts without touching the payments table.
 */
@Injectable()
export class PaymentFraudHistoryAdapter implements FraudHistoryPort {
  constructor(
    @InjectRepository(Payment)
    private readonly payments: Repository<Payment>,
  ) {}

  async dailyBillTotal(
    userId: string,
    dayStart: Date,
    manager?: EntityManager,
  ): Promise<string> {
    const row = await (manager?.getRepository(Payment) ?? this.payments)
      .createQueryBuilder('payment')
      .select('COALESCE(SUM(payment.amount), 0)', 'total')
      .where('payment.initiated_by_user_id = :userId', { userId })
      .andWhere('payment.created_at >= :dayStart', { dayStart })
      .andWhere('payment.state IN (:...states)', {
        states: DAILY_COUNTED_STATES,
      })
      .getRawOne<{ total: string }>();
    return normalizeMoney(String(row?.total ?? '0'));
  }

  async countAttemptsSince(
    userId: string,
    since: Date,
    excludePaymentId: string,
    manager?: EntityManager,
  ): Promise<number> {
    return (manager?.getRepository(Payment) ?? this.payments)
      .createQueryBuilder('payment')
      .where('payment.initiated_by_user_id = :userId', { userId })
      .andWhere('payment.created_at >= :since', { since })
      .andWhere('payment.id <> :excludePaymentId', { excludePaymentId })
      .getCount();
  }
}
