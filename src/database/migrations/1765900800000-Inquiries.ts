import { MigrationInterface, QueryRunner } from 'typeorm';

export class Inquiries1765900800000 implements MigrationInterface {
  name = 'Inquiries1765900800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Payment Processing owns inquiries (ADR-0003). Foreign-module
    // columns are plain uuids with no FKs across module boundaries.
    await queryRunner.query(`
      CREATE TABLE "inquiries" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "requester_user_id" uuid NOT NULL,
        "biller_service_id" uuid NOT NULL,
        "account_ref" varchar(255) NOT NULL,
        "amount" numeric(18,2) NOT NULL,
        "fee" numeric(18,2) NOT NULL,
        "total" numeric(18,2) NOT NULL,
        "biller_reference" varchar(128) NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "payment_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_inquiries_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_inquiries_requester_user_id"
      ON "inquiries" ("requester_user_id")
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_inquiries_payment_id"
      ON "inquiries" ("payment_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_inquiries_payment_id"`);
    await queryRunner.query(`DROP INDEX "IDX_inquiries_requester_user_id"`);
    await queryRunner.query(`DROP TABLE "inquiries"`);
  }
}
