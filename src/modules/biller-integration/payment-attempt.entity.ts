import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** One row per call to a biller (requirements section 3, ER design). */
export enum AttemptType {
  SEND = 'SEND',
  REQUERY = 'REQUERY',
  CALLBACK = 'CALLBACK',
}

export enum AttemptOutcome {
  CONFIRMED = 'CONFIRMED',
  REFUSED = 'REFUSED',
  ACCEPTED = 'ACCEPTED',
  TIMEOUT = 'TIMEOUT',
  ERROR = 'ERROR',
  DUPLICATE = 'DUPLICATE',
}

/**
 * Biller Integration owns `payment_attempts` (ADR-0003): every gateway
 * call/callback/re-query attempt is recorded here.
 */
@Entity('payment_attempts')
export class PaymentAttempt {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'payment_id', type: 'uuid' })
  paymentId!: string;

  @Column({ name: 'attempt_type', type: 'varchar', length: 10 })
  attemptType!: AttemptType;

  @Column({ name: 'request_payload', type: 'jsonb', nullable: true })
  requestPayload!: Record<string, unknown> | null;

  @Column({ name: 'response_payload', type: 'jsonb', nullable: true })
  responsePayload!: Record<string, unknown> | null;

  @Column({ name: 'biller_error_code', type: 'varchar', length: 30, nullable: true })
  billerErrorCode!: string | null;

  @Column({ type: 'varchar', length: 10 })
  outcome!: AttemptOutcome;

  @Column({ name: 'duration_ms', type: 'integer', nullable: true })
  durationMs!: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
