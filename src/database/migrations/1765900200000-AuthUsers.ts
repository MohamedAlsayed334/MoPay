import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuthUsers1765900200000 implements MigrationInterface {
  name = 'AuthUsers1765900200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "user_role" AS ENUM ('CUSTOMER', 'AGENT', 'SUPPORT', 'ADMIN')
    `);
    await queryRunner.query(`
      CREATE TABLE "users" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "phone" varchar(30) NOT NULL,
        "password_hash" varchar(200) NOT NULL,
        "role" "user_role" NOT NULL DEFAULT 'CUSTOMER',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_users_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_users_phone" UNIQUE ("phone")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "users"`);
    await queryRunner.query(`DROP TYPE "user_role"`);
  }
}
