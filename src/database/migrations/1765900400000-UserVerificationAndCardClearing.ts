import { MigrationInterface, QueryRunner } from 'typeorm';

export class UserVerificationAndCardClearing1765900400000 implements MigrationInterface {
  name = 'UserVerificationAndCardClearing1765900400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // VerificationLevel from docs/design/02 (BASIC, VERIFIED); every
    // registered customer starts at BASIC (US-1).
    await queryRunner.query(`
      CREATE TYPE "verification_level" AS ENUM ('BASIC', 'VERIFIED')
    `);
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN "verification_level" "verification_level" NOT NULL DEFAULT 'BASIC'
    `);

    // Simulated card top-ups (US-4) are double-entry too: the customer
    // wallet is credited and this external-funds system wallet is the
    // offsetting debit, so the journal still sums to zero per transaction.
    await queryRunner.query(`
      INSERT INTO "wallets" ("id", "kind", "system_code", "currency")
      VALUES ('00000000-0000-0000-0000-000000000103', 'SYSTEM', 'CARD_CLEARING', 'EGP')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "wallets" WHERE "system_code" = 'CARD_CLEARING'
    `);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "verification_level"`);
    await queryRunner.query(`DROP TYPE "verification_level"`);
  }
}
