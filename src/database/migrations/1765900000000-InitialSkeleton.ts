import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSkeleton1765900000000 implements MigrationInterface {
  name = 'InitialSkeleton1765900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);
  }

  public async down(): Promise<void> {
    // pgcrypto extension is shared infrastructure; no-op rollback.
  }
}
