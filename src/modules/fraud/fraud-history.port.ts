import type { EntityManager } from 'typeorm';

/**
 * Payment history needed by the fraud rules. Fraud Checks owns the rules
 * and block records; Payment Processing owns the payments table, so it
 * supplies these counts through this port (ADR-0003).
 * The optional manager lets a caller keep the reads inside its transaction
 * instead of taking a second pool connection while holding the first.
 */
export interface FraudHistoryPort {
  /** Bill amounts (D-1 states only) paid by the user since `dayStart`. */
  dailyBillTotal(
    userId: string,
    dayStart: Date,
    manager?: EntityManager,
  ): Promise<string>;
  /** All payment attempts by the user since `since`, except `excludePaymentId`. */
  countAttemptsSince(
    userId: string,
    since: Date,
    excludePaymentId: string,
    manager?: EntityManager,
  ): Promise<number>;
}
