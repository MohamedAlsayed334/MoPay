import { MigrationInterface, QueryRunner } from 'typeorm';

export class PaymentAttempts1765901000000 implements MigrationInterface {
  name = 'PaymentAttempts1765901000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "payment_attempts" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "payment_id" uuid NOT NULL,
        "attempt_type" varchar(10) NOT NULL,
        "request_payload" jsonb,
        "response_payload" jsonb,
        "biller_error_code" varchar(30),
        "outcome" varchar(10) NOT NULL,
        "duration_ms" integer,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_payment_attempts_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_payment_attempts_payment_id"
          FOREIGN KEY ("payment_id") REFERENCES "payments"("id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_payment_attempts_payment_id"
      ON "payment_attempts" ("payment_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_payment_attempts_payment_id"`);
    await queryRunner.query(`DROP TABLE "payment_attempts"`);
  }
}
