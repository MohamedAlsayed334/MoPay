import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Small event-fed projection owned by Reconciliation (ADR-0003). The worker
 * never reads the payments table; this view stores only what events carry.
 */
@Entity('reconciliation_payment_view')
export class ReconciliationPaymentView {
  @PrimaryColumn({ name: 'payment_reference', type: 'varchar', length: 64 })
  paymentReference!: string;

  @Column({ name: 'payment_id', type: 'uuid', nullable: true })
  paymentId!: string | null;

  @Column({ name: 'biller_service_id', type: 'uuid', nullable: true })
  billerServiceId!: string | null;

  @Column({ type: 'numeric', precision: 18, scale: 2 })
  amount!: string;

  @Column({ type: 'varchar', length: 20 })
  state!: string;

  @Column({ name: 'last_event_id', type: 'uuid' })
  lastEventId!: string;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
