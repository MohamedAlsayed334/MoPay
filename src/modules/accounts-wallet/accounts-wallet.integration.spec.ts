import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditModule } from '../platform/audit/audit.module';
import { AuditLog } from '../platform/audit/audit-log.entity';
import { DatabaseModule } from '../platform/database/database.module';
import { AccountsWalletModule } from './accounts-wallet.module';
import { AccountsWalletService, negateMoney } from './accounts-wallet.service';
import { LedgerEntry } from './ledger-entry.entity';
import { Wallet, WalletKind } from './wallet.entity';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Accounts & Wallet ledger (integration)', () => {
  let app: INestApplication;
  let service: AccountsWalletService;
  let wallets: Repository<Wallet>;
  let ledger: Repository<LedgerEntry>;
  let audits: Repository<AuditLog>;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AccountsWalletModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    service = app.get(AccountsWalletService);
    wallets = app.get(getRepositoryToken(Wallet));
    ledger = app.get(getRepositoryToken(LedgerEntry));
    audits = app.get(getRepositoryToken(AuditLog));
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE "audit_logs", "ledger_entries" CASCADE');
    await dataSource.query(
      `DELETE FROM "wallets" WHERE "system_code" IS NULL`,
    );
  });

  async function createWallet(
    overrides: Partial<Pick<Wallet, 'ownerUserId' | 'kind' | 'systemCode'>> = {},
  ): Promise<Wallet> {
    return wallets.save(
      wallets.create({
        ownerUserId: overrides.ownerUserId ?? null,
        kind: overrides.kind ?? WalletKind.USER,
        systemCode: overrides.systemCode ?? null,
        currency: 'EGP',
      }),
    );
  }

  async function seedAvailableFunds(walletId: string, amount: string): Promise<void> {
    const fundingWallet = await createWallet();
    const transactionId = randomUUID();
    await ledger.save([
      ledger.create({
        transactionId,
        walletId,
        bucket: 'AVAILABLE',
        amount,
        type: 'CREDIT',
        paymentId: null,
        refundId: null,
      }),
      ledger.create({
        transactionId,
        walletId: fundingWallet.id,
        bucket: 'AVAILABLE',
        amount: negateMoney(amount),
        type: 'CREDIT',
        paymentId: null,
        refundId: null,
      }),
    ]);
  }

  async function seedHeldFunds(walletId: string, amount: string, paymentId: string): Promise<string> {
    const fundingWallet = await createWallet();
    const transactionId = randomUUID();
    await ledger.save([
      ledger.create({
        transactionId,
        walletId,
        bucket: 'HELD',
        amount,
        type: 'HOLD',
        paymentId,
        refundId: null,
      }),
      ledger.create({
        transactionId,
        walletId: fundingWallet.id,
        bucket: 'AVAILABLE',
        amount: negateMoney(amount),
        type: 'HOLD',
        paymentId,
        refundId: null,
      }),
    ]);
    return transactionId;
  }

  it('hold moves amount from available to held and writes balanced ledger entries in one transaction', async () => {
    const wallet = await createWallet();
    const transactionId = '11111111-1111-1111-1111-111111111111';
    const paymentId = '22222222-2222-2222-2222-222222222222';

    // Seed available funds via a ledger entry (opening balance).
    await seedAvailableFunds(wallet.id, '1000.00');

    await service.hold({
      walletId: wallet.id,
      amount: '352.50',
      paymentId,
      transactionId,
    });

    const balance = await service.getBalance(wallet.id);
    expect(balance).toEqual({ available: '647.50', held: '352.50' });

    const entries = await ledger.find({
      where: { transactionId },
      order: { amount: 'ASC' },
    });
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => ({ bucket: e.bucket, amount: e.amount, type: e.type, paymentId: e.paymentId }))).toEqual([
      { bucket: 'AVAILABLE', amount: '-352.50', type: 'HOLD', paymentId },
      { bucket: 'HELD', amount: '352.50', type: 'HOLD', paymentId },
    ]);

    // Double-entry invariant: entries for the transaction sum to 0.
    const sum = await dataSource.query(
      `SELECT COALESCE(SUM(amount), 0) AS sum FROM ledger_entries WHERE transaction_id = $1`,
      [transactionId],
    );
    expect(sum[0].sum).toBe('0.00');
  });

  it('release returns held funds to available and writes balanced ledger entries', async () => {
    const wallet = await createWallet();
    const paymentId = '33333333-3333-3333-3333-333333333333';
    const transactionId = '44444444-4444-4444-4444-444444444444';

    const holdTransactionId = await seedHeldFunds(wallet.id, '352.50', paymentId);

    await service.release({
      walletId: wallet.id,
      amount: '352.50',
      paymentId,
      holdTransactionId,
      transactionId,
    });

    expect(await service.getBalance(wallet.id)).toEqual({
      available: '352.50',
      held: '0.00',
    });

    const entries = await ledger.find({
      where: { transactionId },
      order: { amount: 'ASC' },
    });
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => ({ bucket: e.bucket, amount: e.amount, type: e.type }))).toEqual([
      { bucket: 'HELD', amount: '-352.50', type: 'RELEASE' },
      { bucket: 'AVAILABLE', amount: '352.50', type: 'RELEASE' },
    ]);

    const sum = await dataSource.query(
      `SELECT COALESCE(SUM(amount), 0) AS sum FROM ledger_entries WHERE transaction_id = $1`,
      [transactionId],
    );
    expect(sum[0].sum).toBe('0.00');
  });

  it('rejects a hold that would overspend and leaves the ledger unchanged', async () => {
    const wallet = await createWallet();
    await seedAvailableFunds(wallet.id, '100.00');

    await expect(
      service.hold({
        walletId: wallet.id,
        amount: '352.50',
        paymentId: '55555555-5555-5555-5555-555555555555',
        transactionId: '66666666-6666-6666-6666-666666666666',
      }),
    ).rejects.toThrow('Insufficient available funds');

    expect(await service.getBalance(wallet.id)).toEqual({
      available: '100.00',
      held: '0.00',
    });
    const entries = await ledger.count({ where: { walletId: wallet.id } });
    expect(entries).toBe(1);
  });

  it('concurrent holds on one wallet cannot both spend the same available funds', async () => {
    const wallet = await createWallet();
    await seedAvailableFunds(wallet.id, '600.00');

    const results = await Promise.allSettled([
      service.hold({
        walletId: wallet.id,
        amount: '352.50',
        paymentId: '77777777-7777-7777-7777-777777777777',
        transactionId: '88888888-8888-8888-8888-888888888888',
      }),
      service.hold({
        walletId: wallet.id,
        amount: '352.50',
        paymentId: '99999999-9999-9999-9999-999999999999',
        transactionId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(await service.getBalance(wallet.id)).toEqual({
      available: '247.50',
      held: '352.50',
    });
  });

  it('settle moves the held total to clearing and fee income with zero-sum entries', async () => {
    const payer = await createWallet();
    const clearing = await wallets.findOneByOrFail({ systemCode: 'BILLER_CLEARING' });
    const feeIncome = await wallets.findOneByOrFail({ systemCode: 'FEE_INCOME' });
    const paymentId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const transactionId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

    await seedHeldFunds(payer.id, '352.50', paymentId);

    await service.settle({
      payerWalletId: payer.id,
      billerClearingWalletId: clearing.id,
      feeIncomeWalletId: feeIncome.id,
      amount: '350.00',
      fee: '2.50',
      paymentId,
      transactionId,
    });

    expect(await service.getBalance(payer.id)).toEqual({ available: '0.00', held: '0.00' });
    expect(await service.getBalance(clearing.id)).toEqual({ available: '350.00', held: '0.00' });
    expect(await service.getBalance(feeIncome.id)).toEqual({ available: '2.50', held: '0.00' });

    const entries = await ledger.find({ where: { transactionId } });
    expect(entries).toHaveLength(3);
    const sum = entries.reduce((acc, e) => acc + BigInt(e.amount.replace('.', '')), 0n);
    expect(sum).toBe(0n);
  });

  it('rejects a replay of a balance-changing operation for the same payment', async () => {
    const wallet = await createWallet();
    await seedAvailableFunds(wallet.id, '1000.00');
    const paymentId = '1a1a1a1a-1a1a-1a1a-1a1a-1a1a1a1a1a1a';

    await service.hold({
      walletId: wallet.id,
      amount: '352.50',
      paymentId,
      transactionId: '2b2b2b2b-2b2b-2b2b-2b2b-2b2b2b2b2b2b',
    });

    await expect(
      service.hold({
        walletId: wallet.id,
        amount: '352.50',
        paymentId,
        transactionId: '3c3c3c3c-3c3c-3c3c-3c3c-3c3c3c3c3c3c',
      }),
    ).rejects.toThrow('Ledger operation already applied to this payment');

    expect(await service.getBalance(wallet.id)).toEqual({
      available: '647.50',
      held: '352.50',
    });
  });

  it('refuses to release a hold belonging to a different payment', async () => {
    const wallet = await createWallet();
    const paymentId = '4d4d4d4d-4d4d-4d4d-4d4d-4d4d4d4d4d4d';
    const holdTransactionId = await seedHeldFunds(wallet.id, '352.50', paymentId);

    await expect(
      service.release({
        walletId: wallet.id,
        amount: '352.50',
        paymentId: '6f6f6f6f-6f6f-6f6f-6f6f-6f6f6f6f6f6f',
        holdTransactionId,
        transactionId: '70707070-7070-7070-7070-707070707070',
      }),
    ).rejects.toThrow('No matching hold for this payment');
  });

  it('seeds the FEE_INCOME and BILLER_CLEARING system wallets', async () => {
    const rows = await wallets.find({ where: { kind: WalletKind.SYSTEM } });
    const codes = rows.map((w) => w.systemCode);
    expect(codes).toEqual(expect.arrayContaining(['FEE_INCOME', 'BILLER_CLEARING']));
    expect(rows.every((w) => w.ownerUserId === null)).toBe(true);
  });

  it('rejects money amounts with more than two decimal places', async () => {
    const wallet = await createWallet();

    await expect(
      service.hold({
        walletId: wallet.id,
        amount: '0.005',
        paymentId: '80808080-8080-8080-8080-808080808080',
        transactionId: '90909090-9090-9090-9090-909090909090',
      }),
    ).rejects.toThrow('at most 2 decimal places');
  });

  it('writes an audit row in the same transaction as a balance-changing operation', async () => {
    const wallet = await createWallet();
    await seedAvailableFunds(wallet.id, '400.00');
    const paymentId = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
    const transactionId = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

    await service.hold({
      actorUserId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
      reason: 'hold before ElectroCo call',
      walletId: wallet.id,
      amount: '352.50',
      paymentId,
      transactionId,
    });

    const rows = await audits.find({ where: { entityId: transactionId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'WALLET_HOLD',
      entityType: 'LedgerEntry',
      actorUserId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
      reason: 'hold before ElectroCo call',
    });
    expect(rows[0].details).toMatchObject({ walletId: wallet.id, amount: '352.50', paymentId });
  });

  it('rolls back audit rows when a balance-changing operation fails', async () => {
    const wallet = await createWallet();
    const paymentId = '12121212-1212-1212-1212-121212121212';
    const transactionId = '13131313-1313-1313-1313-131313131313';

    await expect(
      service.hold({
        actorUserId: '14141414-1414-1414-1414-141414141414',
        reason: 'overspend attempt',
        walletId: wallet.id,
        amount: '352.50',
        paymentId,
        transactionId,
      }),
    ).rejects.toThrow('Insufficient available funds');

    expect(await audits.count({ where: { entityId: transactionId } })).toBe(0);
    expect(await ledger.count({ where: { transactionId } })).toBe(0);
  });

  it('enforces zero-sum entries at the database level', async () => {
    const wallet = await createWallet();
    const transactionId = randomUUID();

    await expect(
      ledger.save(
        ledger.create({
          transactionId,
          walletId: wallet.id,
          bucket: 'AVAILABLE',
          amount: '100.00',
          type: 'CREDIT',
          paymentId: null,
          refundId: null,
        }),
      ),
    ).rejects.toThrow(/sum to zero/);
  });

  it('blocks a repeated ledger operation at the database level', async () => {
    const wallet = await createWallet();
    const transactionId = randomUUID();
    const paymentId = randomUUID();
    await ledger.save([
      ledger.create({
        transactionId,
        walletId: wallet.id,
        bucket: 'AVAILABLE',
        amount: '-100.00',
        type: 'HOLD',
        paymentId,
        refundId: null,
      }),
      ledger.create({
        transactionId,
        walletId: wallet.id,
        bucket: 'HELD',
        amount: '100.00',
        type: 'HOLD',
        paymentId,
        refundId: null,
      }),
    ]);

    // A replay with a fresh transaction id still cannot move the same
    // payment/type/bucket/wallet row twice.
    await expect(
      ledger.insert(
        ledger.create({
          transactionId: randomUUID(),
          walletId: wallet.id,
          bucket: 'AVAILABLE',
          amount: '-100.00',
          type: 'HOLD',
          paymentId,
          refundId: null,
        }),
      ),
    ).rejects.toThrow(/unique|duplicate/i);
  });

  it('wallets table has no balance column', async () => {
    const columns = await dataSource.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'wallets'`,
    );
    const names = columns.map((c: { column_name: string }) => c.column_name);
    expect(names).not.toContain('balance');
    expect(names.some((n: string) => n.includes('balance'))).toBe(false);
  });
});
