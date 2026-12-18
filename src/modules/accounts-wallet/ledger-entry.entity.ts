import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Wallet } from './wallet.entity';

export enum LedgerBucket {
  AVAILABLE = 'AVAILABLE',
  HELD = 'HELD',
}

export enum LedgerEntryType {
  TOPUP = 'TOPUP',
  HOLD = 'HOLD',
  RELEASE = 'RELEASE',
  SETTLEMENT = 'SETTLEMENT',
  COMMISSION = 'COMMISSION',
  CREDIT = 'CREDIT',
  REFUND = 'REFUND',
}

@Entity('ledger_entries')
export class LedgerEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'transaction_id', type: 'uuid' })
  transactionId!: string;

  @Column({ name: 'wallet_id', type: 'uuid' })
  walletId!: string;

  @ManyToOne(() => Wallet)
  @JoinColumn({ name: 'wallet_id' })
  wallet?: Wallet;

  @Column({ type: 'varchar', length: 9 })
  bucket!: LedgerBucket | string;

  @Column({ type: 'numeric', precision: 18, scale: 2 })
  amount!: string;

  @Column({ type: 'varchar', length: 12 })
  type!: LedgerEntryType | string;

  @Column({ name: 'payment_id', type: 'uuid', nullable: true })
  paymentId!: string | null;

  @Column({ name: 'refund_id', type: 'uuid', nullable: true })
  refundId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
