import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum ReconciliationItemResult {
  MATCHED = 'MATCHED',
  MISMATCH = 'MISMATCH',
}

/** One comparison result between PayLink state and a settlement record. */
@Entity('reconciliation_items')
export class ReconciliationItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'settlement_file_id', type: 'uuid' })
  settlementFileId!: string;

  @Column({ name: 'payment_reference', type: 'varchar', length: 64 })
  paymentReference!: string;

  @Column({ name: 'biller_reference', type: 'varchar', length: 60 })
  billerReference!: string;

  @Column({
    name: 'biller_amount',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  billerAmount!: string | null;

  @Column({ name: 'paylink_state', type: 'varchar', length: 20, nullable: true })
  paylinkState!: string | null;

  @Column({ type: 'varchar', length: 10 })
  result!: ReconciliationItemResult;

  @Column({ type: 'varchar', length: 255, nullable: true })
  detail!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
