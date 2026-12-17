import { MigrationInterface, QueryRunner } from 'typeorm';

export class BillerCatalog1765900700000 implements MigrationInterface {
  name = 'BillerCatalog1765900700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "billers" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "name" varchar(100) NOT NULL,
        "code" varchar(50) NOT NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_billers_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_billers_code" UNIQUE ("code")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "biller_services" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "biller_id" uuid NOT NULL,
        "name" varchar(100) NOT NULL,
        "code" varchar(50) NOT NULL,
        "category" varchar(30) NOT NULL,
        "required_fields" jsonb NOT NULL DEFAULT '[]',
        "min_amount" numeric(18,2),
        "max_amount" numeric(18,2),
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_biller_services_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_biller_services_biller_id"
          FOREIGN KEY ("biller_id") REFERENCES "billers"("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "IDX_biller_services_biller_id"
      ON "biller_services" ("biller_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_biller_services_biller_id"`);
    await queryRunner.query(`DROP TABLE "biller_services"`);
    await queryRunner.query(`DROP TABLE "billers"`);
  }
}
