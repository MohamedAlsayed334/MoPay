import { randomUUID } from 'node:crypto';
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
import { BillerCatalogModule } from '../biller-catalog/biller-catalog.module';
import { BillerCatalogService } from '../biller-catalog/biller-catalog.service';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import { BillerGatewayFactory } from '../biller-integration/biller-gateway.factory';
import { AttemptType, PaymentAttempt } from '../biller-integration/payment-attempt.entity';
import { FeesModule } from '../fees/fees.module';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { Payment, PaymentState } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import { PaymentProcessingService, PAYMENT_CLOCK, PAYMENT_REQUERY_CONFIG } from './payment-processing.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Timeout to Unknown + DB-scheduled re-queries (integration, US-13/HC2)', () => {
  let app: INestApplication;
  let payments: Repository<Payment>;
  let events: Repository<PaymentEvent>;
  let attempts: Repository<PaymentAttempt>;
  let ledger: Repository<LedgerEntry>;
  let dataSource: DataSource;
  let walletService: AccountsWalletService;
  let catalogService: BillerCatalogService;
  let service: PaymentProcessingService;
  let now: Date;
  let gateway: {
    inquire: jest.Mock;
    pay: jest.Mock;
    requery: jest.Mock;
  };

  beforeAll(async () => {
    now = new Date('2026-12-18T10:00:00.000Z');
    gateway = {
      inquire: jest.fn(),
      pay: jest.fn(),
      requery: jest.fn(),
    };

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
        PaymentProcessingModule,
      ],
    })
      .overrideProvider(BillerGatewayFactory)
      .useValue({ forBiller: () => gateway })
      .overrideProvider(PAYMENT_CLOCK)
      .useValue({ now: () => new Date(now) })
      .overrideProvider(PAYMENT_REQUERY_CONFIG)
      .useValue({ delaysMinutes: [1, 5, 15], maxAttempts: 3 })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    payments = app.get(getRepositoryToken(Payment));
    events = app.get(getRepositoryToken(PaymentEvent));
    attempts = app.get(getRepositoryToken(PaymentAttempt));
    ledger = app.get(getRepositoryToken(LedgerEntry));
    dataSource = app.get(DataSource);
    walletService = app.get(AccountsWalletService);
    catalogService = app.get(BillerCatalogService);
    service = app.get(PaymentProcessingService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    gateway.inquire.mockReset();
    gateway.pay.mockReset();
    gateway.requery.mockReset();
    now = new Date('2026-12-18T10:00:00.000Z');
    await dataSource.query(
      'TRUNCATE "payment_attempts", "payment_events", "payments", "inquiries", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
    await dataSource.query('DELETE FROM "biller_services"; DELETE FROM "billers"');
  });

  async function registerFundedUser(amount: string): Promise<{ token: string; userId: string; walletId: string }> {
    const digits = String(Math.floor(10000000 + Math.random() * 89999999));
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ phone: `+2010${digits}`, password: 'correct-password' })
      .expect(201);
    const userId = res.body.userId as string;
    const walletId = res.body.walletId as string;
    await walletService.topUpCard({ ownerUserId: userId, amount });
    return { token: res.body.accessToken as string, userId, walletId };
  }

  async function createElectroCoService(): Promise<string> {
    const biller = await catalogService.createBiller({ name: 'ElectroCo', code: 'ELECTROCO' });
    const svc = await catalogService.createService(biller.id, {
      name: 'Electricity bill',
      code: 'ELECTRICITY',
      category: 'ELECTRICITY',
      requiredFields: ['meterNumber'],
    });
    return svc.id;
  }

  async function createUnknownPayment(): Promise<{ reference: string; walletId: string; userId: string; token: string }> {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();
    gateway.inquire.mockResolvedValue({ amount: '350.00', billerReference: 'BILL-1' });
    gateway.pay.mockResolvedValue({ outcome: 'TIMEOUT' });

    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ billerServiceId, accountRef: 'METER-TIMEOUT12' })
      .expect(201);

    const paid = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({ inquiryId: inquiry.body.id })
      .expect(201);

    return { reference: paid.body.reference, walletId: user.walletId, userId: user.userId, token: user.token };
  }

  it('US-13/HC2: a 10s-timeout becomes Unknown, money stays held, and status says being processed', async () => {
    const created = await createUnknownPayment();

    const payment = await payments.findOneByOrFail({ reference: created.reference });
    expect(payment.state).toBe(PaymentState.Unknown);
    expect(payment.nextRequeryAt).toEqual(new Date('2026-12-18T10:01:00.000Z'));
    expect(payment.requeryCount).toBe(0);

    expect(await walletService.getBalance(created.walletId)).toEqual({ available: '647.50', held: '352.50' });
    const rows = await ledger.find({ where: { paymentId: payment.id } });
    // hold only (2 entries) - no settlement/refund
    expect(rows).toHaveLength(2);

    const status = await request(app.getHttpServer())
      .get(`/payments/${created.reference}`)
      .set('Authorization', `Bearer ${created.token}`)
      .expect(200);
    expect(status.body.status).toBe('PROCESSING');
    expect(String(status.body.message)).toMatch(/being processed/i);
  });

  it('US-13: re-query at 1 minute confirms a timed-out payment', async () => {
    const created = await createUnknownPayment();
    gateway.requery.mockResolvedValue({ outcome: 'CONFIRMED', billerReference: 'RCPT-1' });

    now = new Date('2026-12-18T10:01:00.000Z');
    const result = await service.processDueRequeries();
    expect(result.processed).toBe(1);

    const payment = await payments.findOneByOrFail({ reference: created.reference });
    expect(payment.state).toBe(PaymentState.Completed);
    expect(payment.nextRequeryAt).toBeNull();
    expect(payment.requeryCount).toBe(1);
    expect(await walletService.getBalance(created.walletId)).toEqual({ available: '647.50', held: '0.00' });

    const requeryAttempts = await attempts.find({ where: { paymentId: payment.id, attemptType: AttemptType.REQUERY } });
    expect(requeryAttempts).toHaveLength(1);
    expect(requeryAttempts[0].outcome).toBe('CONFIRMED');
  });

  it('US-13: re-query refusal moves Unknown to Failed then auto-refunds the hold (US-32/HC3)', async () => {
    const created = await createUnknownPayment();
    gateway.requery.mockResolvedValue({ outcome: 'REFUSED', reason: 'BILLER_REFUSED' });

    now = new Date('2026-12-18T10:01:00.000Z');
    await service.processDueRequeries();

    const payment = await payments.findOneByOrFail({ reference: created.reference });
    expect(payment.state).toBe(PaymentState.Refunded);
    expect(payment.nextRequeryAt).toBeNull();
    expect(payment.requeryCount).toBe(1);

    expect(await walletService.getBalance(created.walletId)).toEqual({
      available: '1000.00',
      held: '0.00',
    });

    const rows = await events.find({
      where: { paymentId: payment.id },
      order: { createdAt: 'ASC' },
    });
    expect(rows.map((r) => r.toState)).toEqual([
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Unknown,
      PaymentState.Failed,
      PaymentState.Refunded,
    ]);
  });

  it('US-13/D-10: three inconclusive re-queries leave payment Unknown with no auto refund', async () => {
    const created = await createUnknownPayment();
    gateway.requery.mockResolvedValue({ outcome: 'TIMEOUT' });

    now = new Date('2026-12-18T10:01:00.000Z');
    await service.processDueRequeries();
    let payment = await payments.findOneByOrFail({ reference: created.reference });
    expect(payment.state).toBe(PaymentState.Unknown);
    expect(payment.requeryCount).toBe(1);
    expect(payment.nextRequeryAt).toEqual(new Date('2026-12-18T10:06:00.000Z'));

    now = new Date('2026-12-18T10:06:00.000Z');
    await service.processDueRequeries();
    payment = await payments.findOneByOrFail({ reference: created.reference });
    expect(payment.state).toBe(PaymentState.Unknown);
    expect(payment.requeryCount).toBe(2);
    expect(payment.nextRequeryAt).toEqual(new Date('2026-12-18T10:21:00.000Z'));

    now = new Date('2026-12-18T10:21:00.000Z');
    await service.processDueRequeries();
    payment = await payments.findOneByOrFail({ reference: created.reference });
    expect(payment.state).toBe(PaymentState.Unknown);
    expect(payment.requeryCount).toBe(3);
    expect(payment.nextRequeryAt).toBeNull();

    // No automatic refund / no release - money still held.
    expect(await walletService.getBalance(created.walletId)).toEqual({ available: '647.50', held: '352.50' });
    const rows = await events.find({ where: { paymentId: payment.id }, order: { createdAt: 'ASC' } });
    expect(rows.map((r) => r.toState)).not.toContain(PaymentState.Refunded);
    expect(rows.map((r) => r.toState)).not.toContain(PaymentState.Failed);
  });
});
