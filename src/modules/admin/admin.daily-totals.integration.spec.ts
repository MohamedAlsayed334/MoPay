import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { Wallet, WalletKind } from '../accounts-wallet/wallet.entity';
import { AuthModule } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { User } from '../auth/user.entity';
import { UserRole } from '../auth/user-role.enum';
import { VerificationLevel } from '../auth/verification-level.enum';
import { BillerCatalogModule } from '../biller-catalog/biller-catalog.module';
import { Biller } from '../biller-catalog/biller.entity';
import { BillerService } from '../biller-catalog/biller-service.entity';
import { Payment, PaymentState } from '../payment-processing/payment.entity';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module';
import { AuditModule } from '../platform/audit/audit.module';
import { PlatformConfigModule } from '../platform/config/platform-config.module';
import { DatabaseModule } from '../platform/database/database.module';
import { AdminModule } from './admin.module';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Admin daily totals (integration, US-28)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let users: Repository<User>;
  let wallets: Repository<Wallet>;
  let billers: Repository<Biller>;
  let services: Repository<BillerService>;
  let payments: Repository<Payment>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        PlatformConfigModule,
        AuthModule,
        AccountsWalletModule,
        BillerCatalogModule,
        PaymentProcessingModule,
        AdminModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get(DataSource);
    users = app.get(getRepositoryToken(User));
    wallets = app.get(getRepositoryToken(Wallet));
    billers = app.get(getRepositoryToken(Biller));
    services = app.get(getRepositoryToken(BillerService));
    payments = app.get(getRepositoryToken(Payment));
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    // Preserve seeded system wallets (e.g. CARD_CLEARING) used by other suites.
    await dataSource.query(
      'TRUNCATE "ledger_entries", "payment_events", "payments", "biller_services", "billers", "audit_logs", "config_settings" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
    await dataSource.query('TRUNCATE "users" CASCADE');
  });

  async function loginAs(
    phone: string,
    role: UserRole,
  ): Promise<{ token: string; userId: string }> {
    const user = await users.save(
      users.create({
        phone,
        passwordHash: hashPassword('admin-password'),
        role,
        verificationLevel: VerificationLevel.VERIFIED,
      }),
    );
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone, password: 'admin-password' })
      .expect(200);
    return { token: login.body.accessToken as string, userId: user.id };
  }

  async function seedPayment(params: {
    ownerId: string;
    walletId: string;
    billerServiceId: string;
    amount: string;
    fee: string;
    state: PaymentState;
    createdAt: string; // ISO timestamptz
  }) {
    const total = (Number(params.amount) + Number(params.fee)).toFixed(2);
    const row = await payments.save(
      payments.create({
        reference: `PAY-${randomUUID()}`,
        initiatedByUserId: params.ownerId,
        payerWalletId: params.walletId,
        billerServiceId: params.billerServiceId,
        accountRef: 'ACC-1',
        amount: params.amount,
        fee: params.fee,
        total,
        state: params.state,
        reason: params.state === PaymentState.Failed ? 'biller refused' : null,
        idempotencyKey: null,
        requestHash: null,
      }),
    );
    await dataSource.query(
      'UPDATE "payments" SET "created_at" = $1, "updated_at" = $1 WHERE "id" = $2',
      [params.createdAt, row.id],
    );
    return row;
  }

  async function seedCommission(params: {
    walletId: string;
    amount: string;
    createdAt: string;
  }) {
    const [feeIncome] = await dataSource.query(
      'SELECT "id" FROM "wallets" WHERE "system_code" = $1',
      ['FEE_INCOME'],
    );
    // Double-entry journal: agent AVAILABLE +commission, FEE_INCOME
    // AVAILABLE -commission, in one transaction. The deferred zero-sum
    // trigger rejects any one-sided row.
    await dataSource.query(
      `INSERT INTO "ledger_entries"
        ("transaction_id","wallet_id","bucket","amount","type","payment_id","refund_id","created_at")
       VALUES
        ($1,$2,'AVAILABLE',$3,'COMMISSION',NULL,NULL,$5),
        ($1,$4,'AVAILABLE',$6,'COMMISSION',NULL,NULL,$5)`,
      [
        randomUUID(),
        params.walletId,
        params.amount,
        feeIncome.id,
        params.createdAt,
        `-${params.amount}`,
      ],
    );
  }

  it('US-28: admin gets daily totals for the Cairo day (counts/amounts/fees, commissions, failures per biller) with midnight boundary', async () => {
    const admin = await loginAs('+2010000000401', UserRole.ADMIN);
    const payer = await users.save(
      users.create({
        phone: '+2010000000402',
        passwordHash: hashPassword('admin-password'),
        role: UserRole.CUSTOMER,
        verificationLevel: VerificationLevel.VERIFIED,
      }),
    );
    const agentWalletOwner = await users.save(
      users.create({
        phone: '+2010000000403',
        passwordHash: hashPassword('admin-password'),
        role: UserRole.AGENT,
        verificationLevel: VerificationLevel.VERIFIED,
      }),
    );
    const agentWallet = await wallets.save(
      wallets.create({
        ownerUserId: agentWalletOwner.id,
        kind: WalletKind.USER,
        systemCode: null,
        currency: 'EGP',
      }),
    );

    const electro = await billers.save(
      billers.create({ name: 'ElectroCo', code: 'ELECTRO', isActive: true }),
    );
    const aqua = await billers.save(
      billers.create({ name: 'AquaCo', code: 'AQUA', isActive: true }),
    );
    const electroSvc = await services.save(
      services.create({
        billerId: electro.id,
        name: 'Electricity',
        code: 'ELECTRICITY',
        category: 'electricity',
        requiredFields: [],
        minAmount: null,
        maxAmount: null,
        isActive: true,
      }),
    );
    const aquaSvc = await services.save(
      services.create({
        billerId: aqua.id,
        name: 'Water',
        code: 'WATER',
        category: 'water',
        requiredFields: [],
        minAmount: null,
        maxAmount: null,
        isActive: true,
      }),
    );

    const payerWallet = await wallets.save(
      wallets.create({
        ownerUserId: payer.id,
        kind: WalletKind.USER,
        systemCode: null,
        currency: 'EGP',
      }),
    );

    // 2026-06-10 in Africa/Cairo is UTC+3 in summer (EEST): Cairo midnight = 2026-06-09T21:00:00Z.
    await seedPayment({
      ownerId: payer.id,
      walletId: payerWallet.id,
      billerServiceId: electroSvc.id,
      amount: '100.00',
      fee: '2.00',
      state: PaymentState.Completed,
      createdAt: '2026-06-10T10:00:00+03:00',
    });
    await seedPayment({
      ownerId: payer.id,
      walletId: payerWallet.id,
      billerServiceId: electroSvc.id,
      amount: '50.00',
      fee: '1.00',
      state: PaymentState.Completed,
      createdAt: '2026-06-10T22:30:00+03:00',
    });
    await seedPayment({
      ownerId: payer.id,
      walletId: payerWallet.id,
      billerServiceId: aquaSvc.id,
      amount: '70.00',
      fee: '3.00',
      state: PaymentState.Failed,
      createdAt: '2026-06-10T08:00:00+03:00',
    });
    await seedPayment({
      ownerId: payer.id,
      walletId: payerWallet.id,
      billerServiceId: aquaSvc.id,
      amount: '30.00',
      fee: '1.00',
      state: PaymentState.Failed,
      createdAt: '2026-06-10T09:00:00+03:00',
    });
    // Rejected same day: not counted as completed amount/fee and not a failure-per-biller in this report.
    await seedPayment({
      ownerId: payer.id,
      walletId: payerWallet.id,
      billerServiceId: electroSvc.id,
      amount: '999.00',
      fee: '9.00',
      state: PaymentState.Rejected,
      createdAt: '2026-06-10T12:00:00+03:00',
    });
    // Boundary: just before Cairo midnight (belongs to previous day).
    await seedPayment({
      ownerId: payer.id,
      walletId: payerWallet.id,
      billerServiceId: electroSvc.id,
      amount: '5.00',
      fee: '0.50',
      state: PaymentState.Completed,
      createdAt: '2026-06-09T23:59:59+03:00',
    });
    // Next day.
    await seedPayment({
      ownerId: payer.id,
      walletId: payerWallet.id,
      billerServiceId: aquaSvc.id,
      amount: '6.00',
      fee: '0.60',
      state: PaymentState.Failed,
      createdAt: '2026-06-11T00:00:00+03:00',
    });

    await seedCommission({ walletId: agentWallet.id, amount: '0.80', createdAt: '2026-06-10T11:00:00+03:00' });
    await seedCommission({ walletId: agentWallet.id, amount: '0.40', createdAt: '2026-06-10T23:00:00+03:00' });
    // Outside day.
    await seedCommission({ walletId: agentWallet.id, amount: '9.99', createdAt: '2026-06-09T23:30:00+03:00' });

    const response = await request(app.getHttpServer())
      .get('/admin/reports/daily-totals')
      .query({ date: '2026-06-10' })
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);

    expect(response.body).toMatchObject({
      date: '2026-06-10',
      paymentCount: 2,
      paymentAmount: '150.00',
      feesEarned: '3.00',
      commissionsPaid: '1.20',
    });
    expect(response.body.failuresPerBiller).toEqual([
      {
        billerId: aqua.id,
        billerCode: 'AQUA',
        billerName: 'AquaCo',
        failedPayments: 2,
      },
    ]);
  });

  it('rejects missing/invalid date and forbids SUPPORT/CUSTOMER', async () => {
    const admin = await loginAs('+2010000000411', UserRole.ADMIN);
    const support = await loginAs('+2010000000412', UserRole.SUPPORT);
    const customer = await loginAs('+2010000000413', UserRole.CUSTOMER);

    await request(app.getHttpServer())
      .get('/admin/reports/daily-totals')
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(400);
    await request(app.getHttpServer())
      .get('/admin/reports/daily-totals')
      .query({ date: '10-06-2026' })
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(400);

    await request(app.getHttpServer())
      .get('/admin/reports/daily-totals')
      .query({ date: '2026-06-10' })
      .set('Authorization', `Bearer ${support.token}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/admin/reports/daily-totals')
      .query({ date: '2026-06-10' })
      .set('Authorization', `Bearer ${customer.token}`)
      .expect(403);
  });
});
