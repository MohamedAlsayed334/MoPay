import { MigrationInterface, QueryRunner } from 'typeorm';

export class Refunds1765901400000 implements MigrationInterface {
  name = 'Refunds1765901400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Accounts & Wallet owns the refund record and its compensating ledger
    // entries (ADR-0003, D-9). No cross-module foreign keys.
    await queryRunner.query(`
      CREATE TABLE "refunds" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "payment_id" uuid NOT NULL,
        "requested_by_user_id" uuid NOT NULL,
        "decided_by_user_id" uuid,
        "status" varchar(10) NOT NULL DEFAULT 'PENDING',
        "amount" numeric(18,2) NOT NULL,
        "fee_amount" numeric(18,2) NOT NULL,
        "reason" varchar(200),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "decided_at" timestamptz,
        CONSTRAINT "PK_refunds_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_refunds_status" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED')),
        CONSTRAINT "CHK_refunds_amount" CHECK ("amount" > 0),
        CONSTRAINT "CHK_refunds_fee_amount" CHECK ("fee_amount" >= 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_refunds_payment_id" ON "refunds" ("payment_id")
    `);
    // At most one open or approved refund per payment, so a payment can
    // never be refunded twice even under concurrent requests/approvals.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_refunds_active_payment"
      ON "refunds" ("payment_id")
      WHERE "status" IN ('PENDING', 'APPROVED')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "UQ_refunds_active_payment"`);
    await queryRunner.query(`DROP INDEX "IDX_refunds_payment_id"`);
    await queryRunner.query(`DROP TABLE "refunds"`);
  }
}
