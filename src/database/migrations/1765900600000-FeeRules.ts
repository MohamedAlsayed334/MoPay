import { MigrationInterface, QueryRunner } from 'typeorm';

export class FeeRules1765900600000 implements MigrationInterface {
  name = 'FeeRules1765900600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Fees & Commissions owns fee_rules (phase2-spec). biller_service_id
    // is a plain uuid with NO FK: the biller catalog is a parallel
    // ticket that does not exist yet, so promotions match by value.
    await queryRunner.query(`
      CREATE TABLE "fee_rules" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "biller_service_id" uuid,
        "category" varchar(32),
        "rule_type" varchar(10) NOT NULL,
        "fixed_fee" numeric(18,2),
        "percent" numeric(18,2),
        "min_fee" numeric(18,2),
        "tier_threshold" numeric(18,2),
        "tier_fee_below" numeric(18,2),
        "tier_fee_above" numeric(18,2),
        "promotion_start" timestamptz,
        "promotion_end" timestamptz,
        "active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_fee_rules_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_fee_rules_rule_type" CHECK ("rule_type" IN ('FIXED', 'PERCENT', 'TIERED', 'PROMOTION'))
      )
    `);

    // US-16 seeded defaults. Fixed UUIDs make the rows discoverable.
    await queryRunner.query(`
      INSERT INTO "fee_rules" (
        "id", "biller_service_id", "category", "rule_type",
        "fixed_fee", "percent", "min_fee",
        "tier_threshold", "tier_fee_below", "tier_fee_above", "active"
      ) VALUES
        ('00000000-0000-0000-0000-000000000201', NULL, 'ELECTRICITY', 'FIXED', 2.50, NULL, NULL, NULL, NULL, NULL, true),
        ('00000000-0000-0000-0000-000000000202', NULL, 'WATER', 'FIXED', 2.50, NULL, NULL, NULL, NULL, NULL, true),
        ('00000000-0000-0000-0000-000000000203', NULL, 'MOBILE', 'PERCENT', NULL, 1.50, 1.00, NULL, NULL, NULL, true),
        ('00000000-0000-0000-0000-000000000204', NULL, 'INTERNET', 'TIERED', NULL, NULL, NULL, 200.00, 2.00, 4.00, true)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "fee_rules"`);
  }
}
