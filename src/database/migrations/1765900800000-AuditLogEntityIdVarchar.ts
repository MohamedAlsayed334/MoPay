import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditLogEntityIdVarchar1765900800000 implements MigrationInterface {
  name = 'AuditLogEntityIdVarchar1765900800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Config keys such as daily_limit_basic are not UUIDs, so the
    // audit entity reference must hold more than UUID text.
    await queryRunner.query(`
      ALTER TABLE "audit_logs"
        ALTER COLUMN "entity_id" TYPE varchar(120) USING "entity_id"::text
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "audit_logs"
        ALTER COLUMN "entity_id" TYPE uuid USING "entity_id"::uuid
    `);
  }
}
