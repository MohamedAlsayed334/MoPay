import { UserRole } from '../auth/user-role.enum';
import { VerificationLevel } from '../auth/verification-level.enum';

export type FraudRejectionReason =
  | 'ACCOUNT_BLOCKED'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'DAILY_LIMIT_EXCEEDED'
  | 'VELOCITY_LIMIT_EXCEEDED';

export type FraudDecision =
  | { allowed: true }
  | { allowed: false; reason: FraudRejectionReason };

export interface FraudCheckParams {
  userId: string;
  role: UserRole;
  verificationLevel: VerificationLevel;
  amount: string;
  /** Current payment row, excluded from the attempt count (D-4). */
  paymentId: string;
}

/** Config values for one check, resolved once before the rule chain runs. */
export interface FraudLimits {
  minAmountCents: bigint;
  maxAmountCents: bigint;
  dailyLimitCents: bigint;
  /** 0 means the velocity rule is off (agents by default, D-8). */
  velocityMaxAttempts: number;
  velocityWindowSeconds: number;
  velocityBlockSeconds: number;
}

/** Facts a rule needs; rules stay pure, the service gathers them. */
export interface FraudRuleContext {
  amountCents: bigint;
  hasActiveBlock: boolean;
  usedTodayCents: bigint;
  priorAttempts: number;
  limits: FraudLimits;
  /** Stores the AUTO block + audit row inside the caller's transaction. */
  recordAutoBlock(): Promise<void>;
}
