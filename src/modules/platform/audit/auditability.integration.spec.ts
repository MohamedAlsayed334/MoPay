import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { SeedDefaultConfig1765900900000 } from '../../../database/migrations/1765900900000-SeedDefaultConfig';
import { AccountsWalletModule } from '../../accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../../accounts-wallet/accounts-wallet.service';
import { LedgerEntry } from '../../accounts-wallet/ledger-entry.entity';
import { AdminModule } from '../../admin/admin.module';
import { AdminService } from '../../admin/admin.service';
import { User } from '../../auth/user.entity';
import { UserRole } from '../../auth/user-role.enum';
import { VerificationLevel } from '../../auth/verification-level.enum';
import { AuditModule } from './audit.module';
import { AuditLog } from './audit-log.entity';
import { PlatformConfigModule } from '../config/platform-config.module';
import { DatabaseModule } from '../database/database.module';

/**
 * NFR-5 (issue #70): every money movement and admin action has an AuditLog
 * row with who, when and why. The count comparison uses real service calls so
 * the ledger write and the audit write are the ones production code performs.
 */
const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('auditability count check (NFR-5)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let walletService: AccountsWalletService;
  let adminService: AdminService;
  let ledger: Repository<LedgerEntry>;
  let audits: Repository<AuditLog>;
  let users: Repository<User>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        PlatformConfigModule,
        AccountsWalletModule,
        AdminModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get(DataSource);
    walletService = app.get(AccountsWalletService);
    adminService = app.get(AdminService);
    ledger = app.get(getRepositoryToken(LedgerEntry));
    audits = app.get(getRepositoryToken(AuditLog));
    users = app.get(getRepositoryToken(User));

    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await new SeedDefaultConfig1765900900000().up(runner);
    await runner.release();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE "audit_logs", "ledger_entries" CASCADE');
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
    await dataSource.query('DELETE FROM "users"');
    await dataSource.query(
      `UPDATE "config_settings" SET "value" = '5000', "updated_by" = NULL
       WHERE "key" = 'daily_limit_basic'`,
    );
  });

  async function createAdmin(): Promise<User> {
    return users.save(
      users.create({
        phone: `+2010${randomUUID().replace(/-/g, '').slice(0, 8)}`,
        passwordHash: 'test-only-hash',
        role: UserRole.ADMIN,
        verificationLevel: VerificationLevel.BASIC,
      }),
    );
  }

  function expectAudited(entry: AuditLog): void {
    expect(entry.actorUserId).toBeTruthy();
    expect(entry.createdAt).toBeInstanceOf(Date);
    expect(entry.reason.length).toBeGreaterThan(0);
  }

  it('audits every money movement and admin action with who, when and why', async () => {
    const admin = await createAdmin();
    const { userId, walletId } = await walletService.registerCustomer({
      phone: `+2011${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      passwordHash: 'test-only-hash',
    });

    const { transactionId: topUpTx } = await walletService.topUpCard({
      ownerUserId: userId,
      amount: '1000.00',
      actorUserId: userId,
      reason: 'NFR-5 test top-up',
    });
    const paymentId = randomUUID();
    const holdTx = randomUUID();
    await walletService.hold({
      walletId,
      amount: '100.00',
      paymentId,
      transactionId: holdTx,
      actorUserId: userId,
      reason: 'NFR-5 test hold',
    });
    const releaseTx = randomUUID();
    await walletService.release({
      walletId,
      amount: '100.00',
      paymentId,
      holdTransactionId: holdTx,
      transactionId: releaseTx,
      actorUserId: userId,
      reason: 'NFR-5 test release',
    });
    await adminService.updateConfig('daily_limit_basic', '6000', admin.id);

    // Count comparison: one audit row per money-movement transaction.
    const moneyTxIds = [topUpTx, holdTx, releaseTx];
    const ledgerTransactions = await ledger
      .createQueryBuilder('entry')
      .select('DISTINCT entry.transaction_id', 'transactionId')
      .where('entry.transaction_id IN (:...ids)', { ids: moneyTxIds })
      .getRawMany<{ transactionId: string }>();
    expect(ledgerTransactions).toHaveLength(moneyTxIds.length);

    const moneyAudits = await audits.find({
      where: { entityType: 'LedgerEntry' },
    });
    expect(moneyAudits).toHaveLength(moneyTxIds.length);
    expect(new Set(moneyAudits.map((entry) => entry.entityId))).toEqual(
      new Set(moneyTxIds),
    );
    moneyAudits.forEach(expectAudited);

    const configAudits = await audits.find({
      where: { entityType: 'ConfigSetting' },
    });
    expect(configAudits).toHaveLength(1);
    expect(configAudits[0]).toMatchObject({
      action: 'CONFIG_UPDATED',
      entityId: 'daily_limit_basic',
      actorUserId: admin.id,
    });
    expectAudited(configAudits[0]);
  });
});
