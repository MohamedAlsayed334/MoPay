import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { LedgerEntry } from '../accounts-wallet/ledger-entry.entity';
import { AuthModule } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { User } from '../auth/user.entity';
import { UserRole } from '../auth/user-role.enum';
import { VerificationLevel } from '../auth/verification-level.enum';
import { BillerCatalogModule } from '../biller-catalog/biller-catalog.module';
import { BillerCatalogService } from '../biller-catalog/biller-catalog.service';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import { FeesModule } from '../fees/fees.module';
import { Inquiry } from '../payment-processing/inquiry.entity';
import { Payment, PaymentState } from '../payment-processing/payment.entity';
import { PaymentEvent } from '../payment-processing/payment-event.entity';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module';
import { AuditLog } from '../platform/audit/audit-log.entity';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { centsToMoney, moneyToCents } from '../platform/money/money';
import { AccountBlock, BlockType } from './account-block.entity';
import { FraudModule } from './fraud.module';

const nodeRequire = createRequire(__filename);
const { createMockServer } = nodeRequire('../../../mocks/server.js') as {
  createMockServer: () => Server;
};

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

const DEFAULT_FRAUD_CONFIG = `
  INSERT INTO "config_settings" ("key", "value", "updated_by") VALUES
    ('daily_limit_basic', '5000', NULL),
    ('daily_limit_verified', '30000', NULL),
    ('daily_limit_agent', '30000', NULL),
    ('min_amount', '5', NULL),
    ('max_amount', '10000', NULL),
    ('velocity_max_attempts', '5', NULL),
    ('velocity_window_seconds', '60', NULL),
    ('velocity_block_seconds', '600', NULL),
    ('velocity_max_attempts_agent', '0', NULL)
  ON CONFLICT ("key") DO UPDATE
    SET "value" = EXCLUDED."value", "updated_by" = NULL
`;

// T11 / issue #21: fraud checks at the pay seam (US-18, US-19, US-21, D-1/D-2/D-4/D-5).
// - Daily bill limits per verification level with DAILY_LIMIT_EXCEEDED.
// - Amount range 5-10,000 with AMOUNT_OUT_OF_RANGE.
// - Velocity: 5 attempts in 60 s rejects the 6th and auto-blocks for 10 minutes.
// - Support MANUAL block/unblock with ACCOUNT_BLOCKED and audited actions.
describeIfInfra('Fraud checks: limits, velocity and account blocks (integration, T11/#21)', () => {
  let app: INestApplication;
  let payments: Repository<Payment>;
  let events: Repository<PaymentEvent>;
  let blocks: Repository<AccountBlock>;
  let ledger: Repository<LedgerEntry>;
  let audits: Repository<AuditLog>;
  let users: Repository<User>;
  let dataSource: DataSource;
  let walletService: AccountsWalletService;
  let catalogService: BillerCatalogService;
  let mockServer: Server;
  const previousBaseUrl = process.env.ELECTROCO_BASE_URL;

  beforeAll(async () => {
    mockServer = createMockServer();
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const address = mockServer.address() as AddressInfo;
    process.env.ELECTROCO_BASE_URL = `http://127.0.0.1:${address.port}`;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        AccountsWalletModule,
        BillerCatalogModule,
        FeesModule,
        BillerIntegrationModule,
        FraudModule,
        PaymentProcessingModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    payments = app.get(getRepositoryToken(Payment));
    events = app.get(getRepositoryToken(PaymentEvent));
    blocks = app.get(getRepositoryToken(AccountBlock));
    ledger = app.get(getRepositoryToken(LedgerEntry));
    audits = app.get(getRepositoryToken(AuditLog));
    users = app.get(getRepositoryToken(User));
    dataSource = app.get(DataSource);
    walletService = app.get(AccountsWalletService);
    catalogService = app.get(BillerCatalogService);
  });

  afterAll(async () => {
    if (previousBaseUrl === undefined) {
      delete process.env.ELECTROCO_BASE_URL;
    } else {
      process.env.ELECTROCO_BASE_URL = previousBaseUrl;
    }
    await app?.close();
    mockServer.closeAllConnections?.();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "account_blocks", "payment_attempts", "payment_events", "payments", "inquiries", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
    await dataSource.query('DELETE FROM "biller_services"; DELETE FROM "billers"');
    await dataSource.query(DEFAULT_FRAUD_CONFIG);
  });

  async function registerFundedUser(
    amount: string,
    verificationLevel = VerificationLevel.BASIC,
  ): Promise<{ token: string; userId: string; walletId: string }> {
    const digits = String(Math.floor(10000000 + Math.random() * 89999999));
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ phone: `+2010${digits}`, password: 'correct-password' })
      .expect(201);
    const userId = response.body.userId as string;
    const walletId = response.body.walletId as string;
    if (verificationLevel !== VerificationLevel.BASIC) {
      await users.update({ id: userId }, { verificationLevel });
    }
    await walletService.topUpCard({ ownerUserId: userId, amount });
    return { token: response.body.accessToken as string, userId, walletId };
  }

  async function registerSupport(): Promise<{ token: string; userId: string }> {
    const phone = '+2011' + String(Math.floor(10000000 + Math.random() * 89999999));
    const user = await users.save(
      users.create({
        phone,
        passwordHash: hashPassword('support-password'),
        role: UserRole.SUPPORT,
        verificationLevel: VerificationLevel.BASIC,
      }),
    );
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone, password: 'support-password' })
      .expect(200);
    return { token: login.body.accessToken as string, userId: user.id };
  }

  async function createElectroCoService(): Promise<string> {
    const biller = await catalogService.createBiller({
      name: 'ElectroCo',
      code: 'ELECTROCO',
    });
    const service = await catalogService.createService(biller.id, {
      name: 'Electricity bill',
      code: 'ELECTRICITY',
      category: 'ELECTRICITY',
      requiredFields: ['meterNumber'],
    });
    return service.id;
  }

  async function seedPayment(
    user: { userId: string; walletId: string },
    opts: {
      amount: string;
      state: PaymentState;
      billerServiceId?: string;
      createdAt?: Date;
    },
  ): Promise<Payment> {
    const fee = '2.50';
    const repo = dataSource.getRepository(Payment);
    const payment = await repo.save(
      repo.create({
        reference: `PAY-${randomUUID()}`,
        initiatedByUserId: user.userId,
        payerWalletId: user.walletId,
        billerServiceId: opts.billerServiceId ?? randomUUID(),
        accountRef: 'METER-SEED',
        amount: opts.amount,
        fee,
        total: centsToMoney(moneyToCents(opts.amount) + moneyToCents(fee)),
        state: opts.state,
        reason: null,
        idempotencyKey: null,
        requestHash: null,
      }),
    );
    if (opts.createdAt) {
      await dataSource.query('UPDATE "payments" SET "created_at" = $1 WHERE "id" = $2', [
        opts.createdAt,
        payment.id,
      ]);
    }
    return payment;
  }

  async function seedInquiry(
    userId: string,
    billerServiceId: string,
    amount: string,
  ): Promise<Inquiry> {
    const fee = '2.50';
    const repo = dataSource.getRepository(Inquiry);
    return repo.save(
      repo.create({
        requesterUserId: userId,
        billerServiceId,
        accountRef: 'METER-001',
        amount,
        fee,
        total: centsToMoney(moneyToCents(amount) + moneyToCents(fee)),
        billerReference: `BILL-${randomUUID()}`,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        paymentId: null,
      }),
    );
  }

  function pay(token: string, key: string, inquiryId: string): request.Test {
    return request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send({ inquiryId });
  }

  it('US-18: a BASIC customer who used 4,800.00 today is Rejected with DAILY_LIMIT_EXCEEDED when paying 300.00', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();
    await seedPayment(user, {
      amount: '4800.00',
      state: PaymentState.FundsHeld,
      billerServiceId,
    });
    const inquiry = await seedInquiry(user.userId, billerServiceId, '300.00');

    const response = await pay(user.token, 'fraud-daily-reject', inquiry.id).expect(201);

    expect(response.body.state).toBe(PaymentState.Rejected);
    expect(response.body.reason).toBe('DAILY_LIMIT_EXCEEDED');
    const stored = await payments.findOneByOrFail({ id: response.body.id });
    expect(stored.state).toBe(PaymentState.Rejected);
    expect(stored.reason).toBe('DAILY_LIMIT_EXCEEDED');
    expect(await ledger.count({ where: { paymentId: stored.id } })).toBe(0);
  });

  it('US-18: the same BASIC customer can pay 200.00 (4,800.00 + 200.00 = 5,000.00 limit), completing normally', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();
    await seedPayment(user, {
      amount: '4800.00',
      state: PaymentState.FundsHeld,
      billerServiceId,
    });
    const inquiry = await seedInquiry(user.userId, billerServiceId, '200.00');

    const response = await pay(user.token, 'fraud-daily-allow', inquiry.id).expect(201);

    expect(response.body.state).toBe(PaymentState.Completed);
    const stored = await payments.findOneByOrFail({ id: response.body.id });
    const rows = await events.find({
      where: { paymentId: stored.id },
      order: { createdAt: 'ASC' },
    });
    expect(rows.map((e) => e.toState)).toEqual([
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Completed,
    ]);
  });

  it('US-18: a VERIFIED customer is Rejected with DAILY_LIMIT_EXCEEDED when the daily total would exceed 30,000.00', async () => {
    const user = await registerFundedUser('31000.00', VerificationLevel.VERIFIED);
    const billerServiceId = await createElectroCoService();
    await seedPayment(user, {
      amount: '29750.00',
      state: PaymentState.Completed,
      billerServiceId,
    });
    const inquiry = await seedInquiry(user.userId, billerServiceId, '300.00');

    const response = await pay(user.token, 'fraud-daily-verified', inquiry.id).expect(201);

    expect(response.body.state).toBe(PaymentState.Rejected);
    expect(response.body.reason).toBe('DAILY_LIMIT_EXCEEDED');
  });

  it('D-1: Failed, Rejected and Refunded payments do not count toward the daily limit', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();
    for (const state of [
      PaymentState.Failed,
      PaymentState.Rejected,
      PaymentState.Refunded,
    ]) {
      await seedPayment(user, {
        amount: '6000.00',
        state,
        billerServiceId,
      });
    }
    const inquiry = await seedInquiry(user.userId, billerServiceId, '300.00');

    const response = await pay(user.token, 'fraud-daily-excluded-states', inquiry.id).expect(201);

    expect(response.body.state).toBe(PaymentState.Completed);
  });

  it('rejects a bill below the 5.00 minimum or above the 10,000.00 maximum with AMOUNT_OUT_OF_RANGE', async () => {
    const user = await registerFundedUser('20000.00');
    const billerServiceId = await createElectroCoService();
    const low = await seedInquiry(user.userId, billerServiceId, '4.99');
    const high = await seedInquiry(user.userId, billerServiceId, '10000.01');

    const lowResponse = await pay(user.token, 'fraud-range-low', low.id).expect(201);
    expect(lowResponse.body.state).toBe(PaymentState.Rejected);
    expect(lowResponse.body.reason).toBe('AMOUNT_OUT_OF_RANGE');

    const highResponse = await pay(user.token, 'fraud-range-high', high.id).expect(201);
    expect(highResponse.body.state).toBe(PaymentState.Rejected);
    expect(highResponse.body.reason).toBe('AMOUNT_OUT_OF_RANGE');
  });

  it('US-19/D-4/D-5: 5 attempts in 60 s reject the 6th with VELOCITY_LIMIT_EXCEEDED and auto-block for 10 minutes; after 10 minutes payment is allowed', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();
    for (let i = 0; i < 5; i += 1) {
      await seedPayment(user, {
        amount: '10.00',
        state: PaymentState.Rejected,
        billerServiceId,
      });
    }
    const sixth = await seedInquiry(user.userId, billerServiceId, '350.00');

    const before = Date.now();
    const response = await pay(user.token, 'fraud-velocity-6', sixth.id).expect(201);
    expect(response.body.state).toBe(PaymentState.Rejected);
    expect(response.body.reason).toBe('VELOCITY_LIMIT_EXCEEDED');

    const autoBlocks = await blocks.find({ where: { userId: user.userId } });
    expect(autoBlocks).toHaveLength(1);
    const autoBlock = autoBlocks[0];
    expect(autoBlock.blockType).toBe(BlockType.AUTO);
    expect(autoBlock.liftedAt).toBeNull();
    expect(autoBlock.expiresAt).not.toBeNull();
    const durationMs = autoBlock.expiresAt!.getTime() - autoBlock.startsAt.getTime();
    expect(durationMs).toBeGreaterThanOrEqual(9 * 60 * 1000);
    expect(durationMs).toBeLessThanOrEqual(11 * 60 * 1000);
    expect(autoBlock.startsAt.getTime()).toBeGreaterThanOrEqual(before - 5000);
    expect(autoBlock.startsAt.getTime()).toBeLessThanOrEqual(Date.now() + 5000);

    // A new attempt while the AUTO block is active is rejected with ACCOUNT_BLOCKED.
    const blockedInquiry = await seedInquiry(user.userId, billerServiceId, '350.00');
    const blocked = await pay(user.token, 'fraud-velocity-blocked', blockedInquiry.id).expect(201);
    expect(blocked.body.state).toBe(PaymentState.Rejected);
    expect(blocked.body.reason).toBe('ACCOUNT_BLOCKED');

    // 10 minutes later: the block expired and the earlier attempts are outside the 60 s window.
    const past = new Date(Date.now() - 60 * 1000);
    await dataSource.query(
      'UPDATE "account_blocks" SET "expires_at" = $1 WHERE "user_id" = $2',
      [past, user.userId],
    );
    await dataSource.query(
      'UPDATE "payments" SET "created_at" = $1 WHERE "initiated_by_user_id" = $2',
      [new Date(Date.now() - 11 * 60 * 1000), user.userId],
    );
    const later = await seedInquiry(user.userId, billerServiceId, '350.00');
    const allowed = await pay(user.token, 'fraud-velocity-later', later.id).expect(201);

    expect(allowed.body.state).toBe(PaymentState.Completed);
  });

  it('US-21: support blocks an account (ACCOUNT_BLOCKED), unblocks it (payment allowed), and both actions are audited', async () => {
    const user = await registerFundedUser('1000.00');
    const support = await registerSupport();
    const billerServiceId = await createElectroCoService();

    await request(app.getHttpServer())
      .post(`/support/accounts/${randomUUID()}/block`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ reason: 'unknown user' })
      .expect(404);

    await request(app.getHttpServer())
      .post(`/support/accounts/${user.userId}/block`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ reason: 'customer cannot block' })
      .expect(403);

    const blocked = await request(app.getHttpServer())
      .post(`/support/accounts/${user.userId}/block`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ reason: 'suspected fraud' })
      .expect(200);

    expect(blocked.body).toMatchObject({
      userId: user.userId,
      blockType: BlockType.MANUAL,
      reason: 'suspected fraud',
    });
    expect(blocked.body.expiresAt).toBeNull();
    expect(typeof blocked.body.id).toBe('string');

    const manualBlock = await blocks.findOneByOrFail({ id: blocked.body.id });
    expect(manualBlock.createdByUserId).toBe(support.userId);
    expect(manualBlock.liftedAt).toBeNull();

    const blockAudit = await audits.findOne({
      where: { action: 'ACCOUNT_BLOCKED', actorUserId: support.userId },
    });
    expect(blockAudit).not.toBeNull();
    expect(blockAudit?.entityId).toBe(manualBlock.id);

    const blockedInquiry = await seedInquiry(user.userId, billerServiceId, '350.00');
    const rejected = await pay(user.token, 'fraud-manual-blocked', blockedInquiry.id).expect(201);
    expect(rejected.body.state).toBe(PaymentState.Rejected);
    expect(rejected.body.reason).toBe('ACCOUNT_BLOCKED');

    const unblocked = await request(app.getHttpServer())
      .post(`/support/accounts/${user.userId}/unblock`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({})
      .expect(200);
    expect(unblocked.body).toMatchObject({ userId: user.userId, liftedBlocks: 1 });

    const lifted = await blocks.findOneByOrFail({ id: manualBlock.id });
    expect(lifted.liftedAt).not.toBeNull();
    const unblockAudit = await audits.findOne({
      where: { action: 'ACCOUNT_UNBLOCKED', actorUserId: support.userId },
    });
    expect(unblockAudit).not.toBeNull();
    expect(unblockAudit?.entityId).toBe(manualBlock.id);

    const allowedInquiry = await seedInquiry(user.userId, billerServiceId, '350.00');
    const allowed = await pay(user.token, 'fraud-manual-unblocked', allowedInquiry.id).expect(201);
    expect(allowed.body.state).toBe(PaymentState.Completed);
  });

  it('US-21: a support block also rejects the non-inquiry POST /payments body path with ACCOUNT_BLOCKED', async () => {
    const user = await registerFundedUser('1000.00');
    const support = await registerSupport();
    const billerServiceId = await createElectroCoService();

    await request(app.getHttpServer())
      .post(`/support/accounts/${user.userId}/block`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ reason: 'blocked for body path test' })
      .expect(200);

    const response = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'fraud-body-blocked')
      .send({
        billerServiceId,
        accountRef: 'METER-001',
        amount: '350.00',
        fee: '2.50',
      })
      .expect(201);

    expect(response.body.state).toBe(PaymentState.Rejected);
    expect(response.body.reason).toBe('ACCOUNT_BLOCKED');
    expect(await ledger.count({ where: { paymentId: response.body.id } })).toBe(0);
  });
});
