import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

// A const object + union (rather than a TS enum) keeps `FeeRuleType.PROMOTION`
// and plain `'PROMOTION'` interchangeable. Migration rows and TypeORM
// `create()` calls carry literal strings, so the enum's nominal typing was
// too strict for callers of the public entity.
export const FeeRuleType = {
  FIXED: 'FIXED',
  PERCENT: 'PERCENT',
  TIERED: 'TIERED',
  PROMOTION: 'PROMOTION',
} as const;
export type FeeRuleType = (typeof FeeRuleType)[keyof typeof FeeRuleType];

@Entity('fee_rules')
export class FeeRule {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // Plain uuid with no FK: the biller catalog is a parallel ticket and
  // does not exist yet, so promotion matching is by value only.
  @Column({ name: 'biller_service_id', type: 'uuid', nullable: true })
  billerServiceId!: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  category!: string | null;

  @Column({ name: 'rule_type', type: 'varchar', length: 10 })
  ruleType!: FeeRuleType;

  @Column({ name: 'fixed_fee', type: 'numeric', precision: 18, scale: 2, nullable: true })
  fixedFee!: string | null;

  @Column({ type: 'numeric', precision: 18, scale: 2, nullable: true })
  percent!: string | null;

  @Column({ name: 'min_fee', type: 'numeric', precision: 18, scale: 2, nullable: true })
  minFee!: string | null;

  @Column({ name: 'tier_threshold', type: 'numeric', precision: 18, scale: 2, nullable: true })
  tierThreshold!: string | null;

  @Column({ name: 'tier_fee_below', type: 'numeric', precision: 18, scale: 2, nullable: true })
  tierFeeBelow!: string | null;

  @Column({ name: 'tier_fee_above', type: 'numeric', precision: 18, scale: 2, nullable: true })
  tierFeeAbove!: string | null;

  @Column({ name: 'promotion_start', type: 'timestamptz', nullable: true })
  promotionStart!: Date | null;

  @Column({ name: 'promotion_end', type: 'timestamptz', nullable: true })
  promotionEnd!: Date | null;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
