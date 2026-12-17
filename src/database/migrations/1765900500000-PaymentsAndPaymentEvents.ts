import { MigrationInterface, QueryRunner } from 'typeorm';

export class PaymentsAndPaymentEvents1765900500000 implements MigrationInterface {
  name = 'PaymentsAndPaymentEvents1765900500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Payment Processing owns payments/payment_events (ADR-0003). The
    // user/wallet/biller-service columns are plain uuids with no FKs to
    // other modules' tables; the requester-scoped idempotency unique
    // rule is UNIQUE(initiated_by_user_id, idempotency_key) (D-14).
    await queryRunner.query(`
      CREATE TABLE "payments" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "reference" varchar(64) NOT NULL,
        "initiated_by_user_id" uuid NOT NULL,
        "payer_wallet_id" uuid NOT NULL,
        "biller_service_id" uuid NOT NULL,
        "account_ref" varchar(255) NOT NULL,
        "amount" numeric(18,2) NOT NULL,
        "fee" numeric(18,2) NOT NULL,
        "total" numeric(18,2) NOT NULL,
        "state" varchar(20) NOT NULL,
        "reason" varchar(255),
        "idempotency_key" varchar(128),
        "request_hash" varchar(128),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_payments_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_payments_reference" UNIQUE ("reference"),
        CONSTRAINT "UQ_payments_initiated_idempotency" UNIQUE ("initiated_by_user_id", "idempotency_key"),
        CONSTRAINT "CHK_payments_state" CHECK ("state" IN (
          'Initiated', 'FundsHeld', 'SentToBiller', 'Completed',
          'Failed', 'Unknown', 'Rejected', 'Refunded'
        ))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "payment_events" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "payment_id" uuid NOT NULL,
        "from_state" varchar(20) NOT NULL,
        "to_state" varchar(20) NOT NULL,
        "reason" varchar(255),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_payment_events_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_payment_events_payment_id" FOREIGN KEY ("payment_id") REFERENCES "payments"("id"),
        CONSTRAINT "CHK_payment_events_from_state" CHECK ("from_state" IN (
          'Initiated', 'FundsHeld', 'SentToBiller', 'Completed',
          'Failed', 'Unknown', 'Rejected', 'Refunded'
        )),
        CONSTRAINT "CHK_payment_events_to_state" CHECK ("to_state" IN (
          'Initiated', 'FundsHeld', 'SentToBiller', 'Completed',
          'Failed', 'Unknown', 'Rejected', 'Refunded'
        ))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_payment_events_payment_id" ON "payment_events" ("payment_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_payment_events_payment_id"`);
    await queryRunner.query(`DROP TABLE "payment_events"`);
    await queryRunner.query(`DROP TABLE "payments"`);
  }
}
