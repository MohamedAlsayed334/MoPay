import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
} from 'typeorm';
import { PaymentState } from './payment.entity';

export enum OutboxStatus {
  PENDING = 'PENDING',
  PUBLISHED = 'PUBLISHED',
}

export enum OutboxEventType {
  PaymentSentToBiller = 'PaymentSentToBiller',
  PaymentCompleted = 'PaymentCompleted',
  PaymentFailed = 'PaymentFailed',
  PaymentRefunded = 'PaymentRefunded',
  PaymentBecameUnknown = 'PaymentBecameUnknown',
}

/**
 * Only the 5 catalog transitions emit async outbox events (phase2-spec §2);
 * Rejected and FundsHeld stay synchronous/local.
 */
export const OUTBOX_EVENT_TYPE_BY_STATE: Partial<Record<PaymentState, OutboxEventType>> = {
  [PaymentState.SentToBiller]: OutboxEventType.PaymentSentToBiller,
  [PaymentState.Completed]: OutboxEventType.PaymentCompleted,
  [PaymentState.Failed]: OutboxEventType.PaymentFailed,
  [PaymentState.Refunded]: OutboxEventType.PaymentRefunded,
  [PaymentState.Unknown]: OutboxEventType.PaymentBecameUnknown,
};

export interface NotificationTarget {
  phone: string;
}

export interface OutboxEventPayload {
  event_id: string;
  occurred_at: string;
  payment_reference: string;
  requester_user_id: string;
  payer_wallet_id: string;
  biller_service_id: string;
  amount: string;
  fee: string;
  total: string;
  state: PaymentState;
  reason: string | null;
  notification_target: NotificationTarget | null;
}

@Entity('outbox_events')
export class OutboxEvent {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ name: 'event_type', type: 'varchar', length: 40 })
  eventType!: OutboxEventType;

  @Column({ name: 'payment_id', type: 'uuid' })
  paymentId!: string;

  @Column({ type: 'jsonb' })
  payload!: OutboxEventPayload;

  @Column({ type: 'varchar', length: 20, default: OutboxStatus.PENDING })
  status!: OutboxStatus;

  @Column({ type: 'integer', default: 0 })
  attempts!: number;

  @Column({ name: 'last_error', type: 'varchar', length: 500, nullable: true })
  lastError!: string | null;

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
