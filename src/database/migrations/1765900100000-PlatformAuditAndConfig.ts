import { MigrationInterface, QueryRunner } from 'typeorm';

export class PlatformAuditAndConfig1765900100000 implements MigrationInterface {
  name = 'PlatformAuditAndConfig1765900100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "audit_logs" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "actor_user_id" uuid,
        "action" varchar(40) NOT NULL,
        "entity_type" varchar(40) NOT NULL,
        "entity_id" uuid NOT NULL,
        "reason" varchar(200) NOT NULL,
        "details" jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_audit_logs_id" PRIMARY KEY ("id")
      )
    `);
    // actor_user_id / updated_by stay plain uuids (no FK) until the
    // users table exists (T03 auth); add FKs there.
    await queryRunner.query(`
      CREATE TABLE "config_settings" (
        "key" varchar(60) NOT NULL,
        "value" varchar(200) NOT NULL,
        "updated_by" uuid,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_config_settings_key" PRIMARY KEY ("key")
      )
    `);
    // Append-only enforcement at the DB level (US-25): rows can be
    // inserted but never edited or deleted through normal SQL.
    await queryRunner.query(`
      CREATE FUNCTION "prevent_audit_log_mutation"() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'audit_logs is append-only';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER "audit_logs_append_only"
      BEFORE UPDATE OR DELETE ON "audit_logs"
      FOR EACH ROW EXECUTE FUNCTION "prevent_audit_log_mutation"()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER "audit_logs_append_only" ON "audit_logs"`);
    await queryRunner.query(`DROP FUNCTION "prevent_audit_log_mutation"`);
    await queryRunner.query(`DROP TABLE "config_settings"`);
    await queryRunner.query(`DROP TABLE "audit_logs"`);
  }
}
