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
    // Seed the two system accounts from D-17 / ADR-0003. Fixed UUIDs
    // make them discoverable without an extra lookup API.
    await queryRunner.query(`
      INSERT INTO "wallets" ("id", "kind", "system_code", "currency")
      VALUES
        ('00000000-0000-0000-0000-000000000101', 'SYSTEM', 'FEE_INCOME', 'EGP'),
        ('00000000-0000-0000-0000-000000000102', 'SYSTEM', 'BILLER_CLEARING', 'EGP')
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
    // Database-level double-entry invariant: all rows sharing a
    // transaction_id must sum to 0 at COMMIT, even if a caller bypasses
    // the service. Deferrable so a multi-row journal can be inserted.
    await queryRunner.query(`
      CREATE FUNCTION "enforce_ledger_zero_sum"() RETURNS trigger AS $$
      DECLARE
        journal_sum numeric(18,2);
      BEGIN
        SELECT COALESCE(SUM(amount), 0) INTO journal_sum
        FROM "ledger_entries" WHERE "transaction_id" = NEW."transaction_id";
        IF journal_sum <> 0 THEN
          RAISE EXCEPTION 'ledger transaction does not sum to zero';
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER "ledger_entries_zero_sum"
      AFTER INSERT OR UPDATE OR DELETE ON "ledger_entries"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION "enforce_ledger_zero_sum"()
    `);
    // One journal operation per payment/type: a replay with a new
    // transaction id must not move the same funds twice (US-10).
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_ledger_entries_operation"
      ON "ledger_entries" ("payment_id", "type", "bucket", "wallet_id")
      WHERE "payment_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER "ledger_entries_zero_sum" ON "ledger_entries"`);
    await queryRunner.query(`DROP FUNCTION "enforce_ledger_zero_sum"`);
    await queryRunner.query(`DROP INDEX "UQ_ledger_entries_operation"`);
    await queryRunner.query(`DROP INDEX "IDX_ledger_entries_payment_id"`);
    await queryRunner.query(`DROP INDEX "IDX_ledger_entries_transaction_id"`);
    await queryRunner.query(`DROP INDEX "IDX_ledger_entries_wallet_bucket"`);
    await queryRunner.query(`DROP TABLE "ledger_entries"`);
    await queryRunner.query(`DROP TABLE "wallets"`);
  }
}
