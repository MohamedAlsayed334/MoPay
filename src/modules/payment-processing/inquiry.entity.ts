import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Inquiry snapshot (US-8, D-6). Payment Processing owns `inquiries`
 * (ADR-0003). The amount/fee/total are fixed at inquiry time and valid
 * until `expiresAt` (10 minutes by default).
 */
@Entity('inquiries')
export class Inquiry {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'requester_user_id', type: 'uuid' })
  requesterUserId!: string;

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

  @Column({ name: 'biller_reference', type: 'varchar', length: 128 })
  billerReference!: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'payment_id', type: 'uuid', nullable: true })
  paymentId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
