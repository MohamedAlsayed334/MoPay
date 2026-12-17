import { MigrationInterface, QueryRunner } from 'typeorm';

export class FraudAccountBlocks1765901000000 implements MigrationInterface {
  name = 'FraudAccountBlocks1765901000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Fraud Checks owns account_blocks (ADR-0003, ER design 06).
    await queryRunner.query(`
      CREATE TABLE "account_blocks" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL,
        "block_type" varchar(6) NOT NULL,
        "reason" varchar(120) NOT NULL,
        "starts_at" timestamptz NOT NULL DEFAULT now(),
        "expires_at" timestamptz,
        "created_by_user_id" uuid,
        "lifted_at" timestamptz,
        CONSTRAINT "PK_account_blocks_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_account_blocks_type" CHECK ("block_type" IN ('AUTO', 'MANUAL'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_account_blocks_user_id"
      ON "account_blocks" ("user_id")
    `);
    // Fraud limit/velocity defaults (US-18, US-19, D-8). ON CONFLICT keeps
    // re-runs safe and leaves admin-edited values untouched.
    await queryRunner.query(`
      INSERT INTO "config_settings" ("key", "value", "updated_by") VALUES
        ('daily_limit_agent', '30000', NULL),
        ('min_amount', '5', NULL),
        ('max_amount', '10000', NULL),
        ('velocity_max_attempts', '5', NULL),
        ('velocity_window_seconds', '60', NULL),
        ('velocity_block_seconds', '600', NULL),
        ('velocity_max_attempts_agent', '0', NULL)
      ON CONFLICT ("key") DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "config_settings" WHERE "key" IN (
        'daily_limit_agent', 'min_amount', 'max_amount',
        'velocity_max_attempts', 'velocity_window_seconds',
        'velocity_block_seconds', 'velocity_max_attempts_agent'
      )`,
    );
    await queryRunner.query(`DROP INDEX "IDX_account_blocks_user_id"`);
    await queryRunner.query(`DROP TABLE "account_blocks"`);
  }
}
