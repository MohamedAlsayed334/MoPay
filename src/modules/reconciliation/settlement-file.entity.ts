import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** Reconciliation owns settlement_files (ADR-0003). */
@Entity('settlement_files')
export class SettlementFile {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'biller_code', type: 'varchar', length: 40 })
  billerCode!: string;

  @Column({ name: 'business_date', type: 'date' })
  businessDate!: string;

  @Column({ name: 'file_name', type: 'varchar', length: 120 })
  fileName!: string;

  @Column({ name: 'row_count', type: 'integer', default: 0 })
  rowCount!: number;

  @CreateDateColumn({ name: 'uploaded_at', type: 'timestamptz' })
  uploadedAt!: Date;
}
