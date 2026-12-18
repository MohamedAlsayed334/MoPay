import { MigrationInterface, QueryRunner } from 'typeorm';

export class Notifications1765901200000 implements MigrationInterface {
  name = 'Notifications1765901200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "notifications" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "event_id" uuid NOT NULL,
        "payment_reference" varchar(64) NOT NULL,
        "channel" varchar(20) NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'PENDING',
        "message" text NOT NULL,
        "attempt_count" integer NOT NULL DEFAULT 0,
        "last_error" varchar(500),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_notifications_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_notifications_channel" CHECK ("channel" IN ('SMS', 'PUSH')),
        CONSTRAINT "CHK_notifications_status" CHECK ("status" IN ('PENDING', 'SENT', 'UNDELIVERED')),
        CONSTRAINT "UQ_notifications_event_channel" UNIQUE ("event_id", "channel")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_notifications_event_id" ON "notifications" ("event_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_notifications_event_id"`);
    await queryRunner.query(`DROP TABLE "notifications"`);
  }
}
