import { MigrationInterface, QueryRunner } from 'typeorm';

export class Reconciliation1765901300000 implements MigrationInterface {
  name = 'Reconciliation1765901300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Reconciliation owns settlement_files, reconciliation_items and the
    // event-fed reconciliation_payment_view (ADR-0003). No cross-module FKs.
    await queryRunner.query(`
      CREATE TABLE "settlement_files" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "biller_code" varchar(40) NOT NULL,
        "business_date" date NOT NULL,
        "file_name" varchar(120) NOT NULL,
        "row_count" integer NOT NULL DEFAULT 0,
        "uploaded_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_settlement_files_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_settlement_files_biller_date" UNIQUE ("biller_code", "business_date")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "reconciliation_payment_view" (
        "payment_reference" varchar(64) NOT NULL,
        "payment_id" uuid,
        "biller_service_id" uuid,
        "amount" numeric(18,2) NOT NULL,
        "state" varchar(20) NOT NULL,
        "last_event_id" uuid NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_reconciliation_payment_view" PRIMARY KEY ("payment_reference")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "reconciliation_items" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "settlement_file_id" uuid NOT NULL,
        "payment_reference" varchar(64) NOT NULL,
        "biller_reference" varchar(60) NOT NULL,
        "biller_amount" numeric(18,2),
        "paylink_state" varchar(20),
        "result" varchar(10) NOT NULL,
        "detail" varchar(255),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_reconciliation_items_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_reconciliation_items_settlement_file" FOREIGN KEY ("settlement_file_id") REFERENCES "settlement_files"("id"),
        CONSTRAINT "CHK_reconciliation_items_result" CHECK ("result" IN ('MATCHED', 'MISMATCH'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_reconciliation_items_file"
      ON "reconciliation_items" ("settlement_file_id", "payment_reference")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_reconciliation_items_file"`);
    await queryRunner.query(`DROP TABLE "reconciliation_items"`);
    await queryRunner.query(`DROP TABLE "reconciliation_payment_view"`);
    await queryRunner.query(`DROP TABLE "settlement_files"`);
  }
}
