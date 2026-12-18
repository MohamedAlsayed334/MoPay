import { MigrationInterface, QueryRunner } from 'typeorm';

export class OutboxAndWorkerInboxes1765901100000 implements MigrationInterface {
  name = 'OutboxAndWorkerInboxes1765901100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Payment Processing owns outbox_events (ADR-0003). Written inside the
    // same DB transaction as payment state transitions and polled via
    // FOR UPDATE SKIP LOCKED.
    await queryRunner.query(`
      CREATE TABLE "outbox_events" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "event_type" varchar(40) NOT NULL,
        "payment_id" uuid NOT NULL,
        "payload" jsonb NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'PENDING',
        "attempts" integer NOT NULL DEFAULT 0,
        "last_error" varchar(500),
        "published_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_outbox_events_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_outbox_events_payment_id" FOREIGN KEY ("payment_id") REFERENCES "payments"("id"),
        CONSTRAINT "CHK_outbox_events_status" CHECK ("status" IN ('PENDING', 'PUBLISHED'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_outbox_events_pending_created"
      ON "outbox_events" ("created_at", "id")
      WHERE "status" = 'PENDING'
    `);

    // Notifications and Reconciliation own their respective idempotent
    // inbox tables keyed by event_id (ADR-0003).
    await queryRunner.query(`
      CREATE TABLE "notification_inbox" (
        "event_id" uuid NOT NULL,
        "event_type" varchar(40) NOT NULL,
        "payload" jsonb NOT NULL,
        "processed_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_notification_inbox_event_id" PRIMARY KEY ("event_id")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "reconciliation_inbox" (
        "event_id" uuid NOT NULL,
        "event_type" varchar(40) NOT NULL,
        "payload" jsonb NOT NULL,
        "processed_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_reconciliation_inbox_event_id" PRIMARY KEY ("event_id")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "reconciliation_inbox"`);
    await queryRunner.query(`DROP TABLE "notification_inbox"`);
    await queryRunner.query(`DROP INDEX "IDX_outbox_events_pending_created"`);
    await queryRunner.query(`DROP TABLE "outbox_events"`);
  }
}
