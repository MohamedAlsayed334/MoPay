import { MigrationInterface, QueryRunner } from 'typeorm';

export class WalletsAndLedgerEntries1765900300000 implements MigrationInterface {
  name = 'WalletsAndLedgerEntries1765900300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "wallets" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "owner_user_id" uuid,
        "kind" varchar(6) NOT NULL,
        "system_code" varchar(20),
        "currency" char(3) NOT NULL DEFAULT 'EGP',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_wallets_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_wallets_owner_user_id" UNIQUE ("owner_user_id"),
        CONSTRAINT "UQ_wallets_system_code" UNIQUE ("system_code"),
        CONSTRAINT "CHK_wallets_kind" CHECK ("kind" IN ('USER', 'SYSTEM'))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "ledger_entries" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "transaction_id" uuid NOT NULL,
        "wallet_id" uuid NOT NULL,
        "bucket" varchar(9) NOT NULL,
        "amount" numeric(18,2) NOT NULL,
        "type" varchar(12) NOT NULL,
        "payment_id" uuid,
        "refund_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ledger_entries_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_ledger_entries_bucket" CHECK ("bucket" IN ('AVAILABLE', 'HELD')),
        CONSTRAINT "FK_ledger_entries_wallet_id" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "IDX_ledger_entries_wallet_bucket" ON "ledger_entries" ("wallet_id", "bucket")
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_ledger_entries_transaction_id" ON "ledger_entries" ("transaction_id")
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_ledger_entries_payment_id" ON "ledger_entries" ("payment_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_ledger_entries_payment_id"`);
    await queryRunner.query(`DROP INDEX "IDX_ledger_entries_transaction_id"`);
    await queryRunner.query(`DROP INDEX "IDX_ledger_entries_wallet_bucket"`);
    await queryRunner.query(`DROP TABLE "ledger_entries"`);
    await queryRunner.query(`DROP TABLE "wallets"`);
  }
}
