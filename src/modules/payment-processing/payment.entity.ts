import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** The 8 exact payment states (docs/design/05-state-payment.puml, US-11). */
export enum PaymentState {
  Initiated = 'Initiated',
  FundsHeld = 'FundsHeld',
  SentToBiller = 'SentToBiller',
  Completed = 'Completed',
  Failed = 'Failed',
  Unknown = 'Unknown',
  Rejected = 'Rejected',
  Refunded = 'Refunded',
}

@Entity('payments')
export class Payment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 64, unique: true })
  reference!: string;

  // Plain uuid columns: no FKs to other modules' tables (ADR-0003).
  @Column({ name: 'initiated_by_user_id', type: 'uuid' })
  initiatedByUserId!: string;

  @Column({ name: 'payer_wallet_id', type: 'uuid' })
  payerWalletId!: string;

  @Column({ name: 'biller_service_id', type: 'uuid' })
  billerServiceId!: string;

  @Column({ name: 'account_ref', type: 'varchar', length: 255 })
  accountRef!: string;

  @Column({ type: 'numeric', precision: 18, scale: 2 })
  amount!: string;

  @Column({ type: 'numeric', precision: 18, scale: 2 })
  fee!: string;

  @Column({ type: 'numeric', precision: 18, scale: 2 })
  total!: string;

  @Column({ type: 'varchar', length: 20 })
  state!: PaymentState;

  @Column({ type: 'varchar', length: 255, nullable: true })
  reason!: string | null;

  @Column({ name: 'idempotency_key', type: 'varchar', length: 128, nullable: true })
  idempotencyKey!: string | null;

  @Column({ name: 'request_hash', type: 'varchar', length: 128, nullable: true })
  requestHash!: string | null;

  @Column({ name: 'next_requery_at', type: 'timestamptz', nullable: true })
  nextRequeryAt!: Date | null;

  @Column({ name: 'requery_count', type: 'int', default: 0 })
  requeryCount!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
