import { MigrationInterface, QueryRunner } from 'typeorm';

export class PaymentRequerySchedule1765901000000 implements MigrationInterface {
  name = 'PaymentRequerySchedule1765901000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "payments"
      ADD "next_requery_at" timestamptz,
      ADD "requery_count" integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_payments_next_requery_at" ON "payments" ("next_requery_at")
      WHERE "state" = 'Unknown' AND "next_requery_at" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_payments_next_requery_at"`);
    await queryRunner.query(`
      ALTER TABLE "payments"
      DROP COLUMN "requery_count",
      DROP COLUMN "next_requery_at"
    `);
  }
}
