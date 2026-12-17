export const FRAUD_HISTORY_PORT = Symbol('FRAUD_HISTORY_PORT');

/**
 * Payment history needed by the fraud rules. Fraud Checks owns the rules
 * and block records; Payment Processing owns the payments table, so it
 * supplies these counts through this port (ADR-0003).
 */
export interface FraudHistoryPort {
  /** Bill amounts (D-1 states only) paid by the user since `dayStart`. */
  dailyBillTotal(userId: string, dayStart: Date): Promise<string>;
  /** All payment attempts by the user since `since`, except `excludePaymentId`. */
  countAttemptsSince(
    userId: string,
    since: Date,
    excludePaymentId: string,
  ): Promise<number>;
}
