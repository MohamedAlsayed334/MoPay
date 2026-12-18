import { MigrationInterface, QueryRunner } from 'typeorm';

export class SeedDefaultConfig1765900900000 implements MigrationInterface {
  name = 'SeedDefaultConfig1765900900000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // US-24/US-2 defaults so a fresh database can edit the daily limits
    // without a manual insert. ON CONFLICT keeps re-runs safe.
    await queryRunner.query(`
      INSERT INTO "config_settings" ("key", "value", "updated_by") VALUES
        ('daily_limit_basic', '5000', NULL),
        ('daily_limit_verified', '30000', NULL)
      ON CONFLICT ("key") DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "config_settings" WHERE "key" IN ('daily_limit_basic', 'daily_limit_verified')`,
    );
  }
}
