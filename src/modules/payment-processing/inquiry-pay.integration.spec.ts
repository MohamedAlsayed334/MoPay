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
import {
  AttemptOutcome,
  AttemptType,
  PaymentAttempt,
} from '../biller-integration/payment-attempt.entity';
import { FeesModule } from '../fees/fees.module';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { Inquiry } from './inquiry.entity';
import { Payment, PaymentState } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import { PaymentProcessingService } from './payment-processing.service';
import { startMockBillers, type RunningMockBillers } from '../../testing/mock-billers';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

// Seams under test (issue #20, US-8/US-9/D-6):
// - POST /inquiries behind JwtAuthGuard: ElectroCo v1 inquiry snapshot with
//   amount/fee/total and 10-minute expiry; BILL_NOT_FOUND and
//   BILLER_UNAVAILABLE errors create no payment.
// - POST /payments with inquiryId: happy-path pay moves Initiated ->
//   FundsHeld -> SentToBiller -> Completed, returns a reference and charges
//   amount plus fee.
describeIfInfra('ElectroCo inquiry + happy-path pay (integration, US-8/US-9)', () => {
  let app: INestApplication;
  let payments: Repository<Payment>;
  let events: Repository<PaymentEvent>;
  let inquiries: Repository<Inquiry>;
  let attempts: Repository<PaymentAttempt>;
  let ledger: Repository<LedgerEntry>;
  let dataSource: DataSource;
  let walletService: AccountsWalletService;
  let catalogService: BillerCatalogService;
  let paymentService: PaymentProcessingService;
  let gatewayFactory: BillerGatewayFactory;
  let mockBillers: RunningMockBillers;
  const previousBaseUrl = process.env.ELECTROCO_BASE_URL;
  const previousAquaCoBaseUrl = process.env.AQUACO_BASE_URL;

  beforeAll(async () => {
    mockBillers = await startMockBillers();
    process.env.ELECTROCO_BASE_URL = mockBillers.baseUrl;
    process.env.AQUACO_BASE_URL = mockBillers.baseUrl;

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
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    payments = app.get(getRepositoryToken(Payment));
    events = app.get(getRepositoryToken(PaymentEvent));
    inquiries = app.get(getRepositoryToken(Inquiry));
    attempts = app.get(getRepositoryToken(PaymentAttempt));
    ledger = app.get(getRepositoryToken(LedgerEntry));
    dataSource = app.get(DataSource);
    walletService = app.get(AccountsWalletService);
    catalogService = app.get(BillerCatalogService);
    paymentService = app.get(PaymentProcessingService);
    gatewayFactory = app.get(BillerGatewayFactory);
  });

  afterAll(async () => {
    if (previousBaseUrl === undefined) {
      delete process.env.ELECTROCO_BASE_URL;
    } else {
      process.env.ELECTROCO_BASE_URL = previousBaseUrl;
    }
    if (previousAquaCoBaseUrl === undefined) {
      delete process.env.AQUACO_BASE_URL;
    } else {
      process.env.AQUACO_BASE_URL = previousAquaCoBaseUrl;
    }
    await app?.close();
    await mockBillers?.stop();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "payment_attempts", "payment_events", "payments", "inquiries", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
    await dataSource.query(
      'DELETE FROM "biller_services"; DELETE FROM "billers"',
    );
    await dataSource.query("DELETE FROM \"fee_rules\" WHERE \"rule_type\" = 'PROMOTION'");
  });

  async function registerFundedUser(amount: string): Promise<{
    token: string;
    userId: string;
    walletId: string;
  }> {
    const digits = String(Math.floor(10000000 + Math.random() * 89999999));
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ phone: `+2010${digits}`, password: 'correct-password' })
      .expect(201);
    const userId = response.body.userId as string;
    const walletId = response.body.walletId as string;
    await walletService.topUpCard({ ownerUserId: userId, amount });
    return { token: response.body.accessToken as string, userId, walletId };
  }

  async function registerFundedAgent(amount: string): Promise<{
    token: string;
    userId: string;
    walletId: string;
  }> {
    const digits = String(Math.floor(10000000 + Math.random() * 89999999));
    const phone = `+2011${digits}`;
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ phone, password: 'correct-password' })
      .expect(201);
    const userId = response.body.userId as string;
    const walletId = response.body.walletId as string;
    // D-19: agents are created VERIFIED; there is no public endpoint yet.
    await dataSource.query(
      `UPDATE "users" SET "role" = 'AGENT', "verification_level" = 'VERIFIED' WHERE "id" = $1`,
      [userId],
    );
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone, password: 'correct-password' })
      .expect(200);
    await walletService.topUpCard({ ownerUserId: userId, amount });
    return { token: login.body.accessToken as string, userId, walletId };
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

  it('US-8: a valid meter returns amount 350.00, fee 2.50 and total 352.50 with a 10-minute expiry, creating no payment', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();

    const before = Date.now();
    const response = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ billerServiceId, accountRef: 'METER-001' })
      .expect(201);

    expect(response.body).toMatchObject({
      billerServiceId,
      accountRef: 'METER-001',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });
    expect(typeof response.body.id).toBe('string');
    expect(typeof response.body.billerReference).toBe('string');
    const expiresAt = new Date(response.body.expiresAt).getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(before + 9 * 60 * 1000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 11 * 60 * 1000);
    expect(await payments.count()).toBe(0);
    expect(await inquiries.count()).toBe(1);
  });

  it('US-8: an unknown meter returns BILL_NOT_FOUND and creates no payment', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();

    const response = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ billerServiceId, accountRef: 'UNKNOWN-999' })
      .expect(404);

    expect(response.body.code).toBe('BILL_NOT_FOUND');
    expect(await payments.count()).toBe(0);
    expect(await inquiries.count()).toBe(0);
  });

  it('US-8: an unreachable biller returns BILLER_UNAVAILABLE', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();

    const response = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ billerServiceId, accountRef: 'METER-DOWN' })
      .expect(503);

    expect(response.body.code).toBe('BILLER_UNAVAILABLE');
    expect(await payments.count()).toBe(0);
  });

  it('US-9: paying with an inquiry moves Initiated -> FundsHeld -> SentToBiller -> Completed and charges amount plus fee', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();

    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ billerServiceId, accountRef: 'METER-001' })
      .expect(201);

    const paid = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'inquiry-pay-001')
      .send({ inquiryId: inquiry.body.id })
      .expect(201);

    expect(paid.body.reference).toMatch(/^PAY-/);
    expect(paid.body.state).toBe(PaymentState.Completed);
    expect(paid.body).toMatchObject({
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      billerServiceId,
      accountRef: 'METER-001',
    });

    const payment = await payments.findOneByOrFail({ reference: paid.body.reference });
    const paymentEvents = await events.find({
      where: { paymentId: payment.id },
      order: { createdAt: 'ASC' },
    });
    expect(paymentEvents.map((e) => e.toState)).toEqual([
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Completed,
    ]);

    expect(await walletService.getBalance(user.walletId)).toEqual({
      available: '647.50',
      held: '0.00',
    });

    const paymentLedger = await ledger.find({ where: { paymentId: payment.id } });
    const byWallet = new Map<string, bigint>();
    for (const entry of paymentLedger) {
      const cents = BigInt(Math.round(Number(entry.amount) * 100));
      byWallet.set(entry.walletId, (byWallet.get(entry.walletId) ?? 0n) + cents);
    }
    const clearingId = '00000000-0000-0000-0000-000000000102';
    const feeIncomeId = '00000000-0000-0000-0000-000000000101';
    expect(byWallet.get(clearingId)).toBe(35000n);
    expect(byWallet.get(feeIncomeId)).toBe(250n);
    expect(byWallet.get(user.walletId)).toBe(-35250n);

    const attemptRows = await attempts.find({ where: { paymentId: payment.id } });
    expect(attemptRows).toHaveLength(1);
    expect(attemptRows[0]).toMatchObject({
      attemptType: AttemptType.SEND,
      outcome: AttemptOutcome.CONFIRMED,
    });
    expect(typeof attemptRows[0].durationMs).toBe('number');
  });

  async function createAquaCoService(): Promise<string> {
    const biller = await catalogService.createBiller({
      name: 'AquaCo',
      code: 'AQUACO',
    });
    const service = await catalogService.createService(biller.id, {
      name: 'Water bill',
      code: 'WATER',
      category: 'WATER',
      requiredFields: ['accountNumber'],
    });
    return service.id;
  }

  it('US-15/US-32/HC3: an AquaCo refusal maps the reason, releases the hold and ends Refunded', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createAquaCoService();

    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ billerServiceId, accountRef: 'WATER-REFUSE' })
      .expect(201);
    expect(inquiry.body).toMatchObject({
      amount: '180.00',
      fee: '2.50',
      total: '182.50',
    });

    const paid = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'aquaco-refuse-001')
      .send({ inquiryId: inquiry.body.id })
      .expect(201);

    expect(paid.body.state).toBe(PaymentState.Refunded);
    expect(paid.body.reason).toBe('ACCOUNT_REFUSED');

    const payment = await payments.findOneByOrFail({
      reference: paid.body.reference,
    });
    const paymentEvents = await events.find({
      where: { paymentId: payment.id },
      order: { createdAt: 'ASC' },
    });
    expect(paymentEvents.map((e) => e.toState)).toEqual([
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Failed,
      PaymentState.Refunded,
    ]);
    expect(
      paymentEvents.find((e) => e.toState === PaymentState.Failed)?.reason,
    ).toBe('ACCOUNT_REFUSED');

    expect(await walletService.getBalance(user.walletId)).toEqual({
      available: '1000.00',
      held: '0.00',
    });

    const paymentLedger = await ledger.find({ where: { paymentId: payment.id } });
    expect(paymentLedger.map((entry) => entry.type).sort()).toEqual([
      'HOLD',
      'HOLD',
      'RELEASE',
      'RELEASE',
    ]);
    const sum = await dataSource.query(
      'SELECT COALESCE(SUM(amount), 0) AS sum FROM ledger_entries WHERE payment_id = $1',
      [payment.id],
    );
    expect(sum[0].sum).toBe('0.00');

    const attemptRows = await attempts.find({ where: { paymentId: payment.id } });
    expect(attemptRows).toHaveLength(1);
    expect(attemptRows[0]).toMatchObject({
      attemptType: AttemptType.SEND,
      outcome: AttemptOutcome.REFUSED,
      billerErrorCode: 'ACCOUNT_REFUSED',
    });
  });

  it('US-15/HC3: an AquaCo above-bill refusal maps AMOUNT_ABOVE_BILL and ends Failed then Refunded', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createAquaCoService();

    const created = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'aquaco-above-bill-001')
      .send({
        billerServiceId,
        accountRef: 'WATER-001',
        amount: '200.00',
        fee: '2.50',
      })
      .expect(201);
    expect(created.body.state).toBe(PaymentState.Initiated);

    const held = await paymentService.holdForPayment(created.body.id);
    expect(held.state).toBe(PaymentState.FundsHeld);

    const sent = await paymentService.transition(held.id, {
      to: PaymentState.SentToBiller,
      actorUserId: user.userId,
      reason: 'send to AquaCo',
    });
    expect(sent.state).toBe(PaymentState.SentToBiller);

    const gateway = gatewayFactory.forBiller('AQUACO');
    const outcome = await gateway.pay({
      reference: sent.reference,
      accountRef: 'WATER-001',
      amount: '200.00',
    });
    expect(outcome).toEqual({ outcome: 'REFUSED', reason: 'AMOUNT_ABOVE_BILL' });
    if (outcome.outcome !== 'REFUSED') {
      throw new Error(`expected REFUSED outcome, got ${outcome.outcome}`);
    }

    const applied = await paymentService.applyBillerResult({
      reference: sent.reference,
      outcome: outcome.outcome,
      reason: outcome.reason,
      actorUserId: user.userId,
    });

    expect(applied.applied).toBe(true);
    expect(applied.payment.state).toBe(PaymentState.Refunded);
    expect(applied.payment.reason).toBe('AMOUNT_ABOVE_BILL');

    const paymentEvents = await events.find({
      where: { paymentId: sent.id },
      order: { createdAt: 'ASC' },
    });
    expect(paymentEvents.map((e) => e.toState)).toEqual([
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Failed,
      PaymentState.Refunded,
    ]);
    expect(
      paymentEvents.find((e) => e.toState === PaymentState.Failed)?.reason,
    ).toBe('AMOUNT_ABOVE_BILL');

    expect(await walletService.getBalance(user.walletId)).toEqual({
      available: '1000.00',
      held: '0.00',
    });

    const paymentLedger = await ledger.find({ where: { paymentId: sent.id } });
    expect(paymentLedger.map((entry) => entry.type).sort()).toEqual([
      'HOLD',
      'HOLD',
      'RELEASE',
      'RELEASE',
    ]);
    const sum = await dataSource.query(
      'SELECT COALESCE(SUM(amount), 0) AS sum FROM ledger_entries WHERE payment_id = $1',
      [sent.id],
    );
    expect(sum[0].sum).toBe('0.00');
  });

  it('US-6: paying with an inquiry for a disabled biller is refused with BILLER_DISABLED and creates no payment', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();
    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ billerServiceId, accountRef: 'METER-001' })
      .expect(201);

    const service = await catalogService.getBillerService(billerServiceId);
    await catalogService.disableBiller(service.billerId, user.userId);

    const response = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'inquiry-pay-disabled')
      .send({ inquiryId: inquiry.body.id });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('BILLER_DISABLED');
    expect(await payments.count()).toBe(0);
  });

  it('US-17/D-8: an agent-initiated payment debits the agent amount plus fee and credits 1.00 commission on completion', async () => {
    const customer = await registerFundedUser('1000.00');
    const agent = await registerFundedAgent('1000.00');
    const billerServiceId = await createElectroCoService();

    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${agent.token}`)
      .send({ billerServiceId, accountRef: 'METER-001' })
      .expect(201);
    expect(inquiry.body).toMatchObject({
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });

    const paid = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${agent.token}`)
      .set('Idempotency-Key', 'agent-pay-001')
      .send({ inquiryId: inquiry.body.id })
      .expect(201);

    expect(paid.body.state).toBe(PaymentState.Completed);
    const payment = await payments.findOneByOrFail({
      reference: paid.body.reference,
    });

    // Agent: 1000.00 - 352.50 + 1.00 commission = 648.50.
    expect(await walletService.getBalance(agent.walletId)).toEqual({
      available: '648.50',
      held: '0.00',
    });
    // The customer's wallet is not charged.
    expect(await walletService.getBalance(customer.walletId)).toEqual({
      available: '1000.00',
      held: '0.00',
    });

    const paymentLedger = await ledger.find({ where: { paymentId: payment.id } });
    const commissionEntries = paymentLedger.filter(
      (entry) => entry.type === 'COMMISSION',
    );
    expect(commissionEntries).toHaveLength(2);
    const agentCommission = commissionEntries.find(
      (entry) => entry.walletId === agent.walletId,
    );
    const feeIncomeCommission = commissionEntries.find(
      (entry) => entry.walletId !== agent.walletId,
    );
    expect(agentCommission?.amount).toBe('1.00');
    expect(feeIncomeCommission?.amount).toBe('-1.00');

    const sum = await dataSource.query(
      'SELECT COALESCE(SUM(amount), 0) AS sum FROM ledger_entries WHERE payment_id = $1',
      [payment.id],
    );
    expect(sum[0].sum).toBe('0.00');
  });

  it('US-17: a failed agent-initiated payment credits no commission', async () => {
    const agent = await registerFundedAgent('1000.00');
    const billerServiceId = await createAquaCoService();

    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${agent.token}`)
      .send({ billerServiceId, accountRef: 'WATER-REFUSE' })
      .expect(201);

    const paid = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${agent.token}`)
      .set('Idempotency-Key', 'agent-pay-fail-001')
      .send({ inquiryId: inquiry.body.id })
      .expect(201);

    expect(paid.body.state).toBe(PaymentState.Refunded);
    const payment = await payments.findOneByOrFail({
      reference: paid.body.reference,
    });
    const paymentEvents = await events.find({
      where: { paymentId: payment.id },
      order: { createdAt: 'ASC' },
    });
    expect(paymentEvents.map((e) => e.toState)).toContain(PaymentState.Failed);

    expect(await walletService.getBalance(agent.walletId)).toEqual({
      available: '1000.00',
      held: '0.00',
    });
    const commissionEntries = await ledger.find({
      where: { paymentId: payment.id, type: 'COMMISSION' },
    });
    expect(commissionEntries).toHaveLength(0);
  });

  it('US-17/D-7: a promotion that makes the fee 0 credits no commission', async () => {
    const agent = await registerFundedAgent('1000.00');
    const billerServiceId = await createElectroCoService();
    await dataSource.query(
      `INSERT INTO "fee_rules"
        ("biller_service_id", "category", "rule_type", "promotion_start", "promotion_end", "active")
       VALUES ($1, NULL, 'PROMOTION', now() - interval '1 hour', now() + interval '1 hour', true)`,
      [billerServiceId],
    );

    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${agent.token}`)
      .send({ billerServiceId, accountRef: 'METER-001' })
      .expect(201);
    expect(inquiry.body).toMatchObject({
      amount: '350.00',
      fee: '0.00',
      total: '350.00',
    });

    const paid = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${agent.token}`)
      .set('Idempotency-Key', 'agent-pay-promo-001')
      .send({ inquiryId: inquiry.body.id })
      .expect(201);

    expect(paid.body.state).toBe(PaymentState.Completed);
    const payment = await payments.findOneByOrFail({
      reference: paid.body.reference,
    });
    expect(await walletService.getBalance(agent.walletId)).toEqual({
      available: '650.00',
      held: '0.00',
    });
    const commissionEntries = await ledger.find({
      where: { paymentId: payment.id, type: 'COMMISSION' },
    });
    expect(commissionEntries).toHaveLength(0);
  });

  it('D-6: an expired inquiry is refused and creates no payment', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createElectroCoService();
    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ billerServiceId, accountRef: 'METER-001' })
      .expect(201);

    await inquiries.update(
      { id: inquiry.body.id },
      { expiresAt: new Date(Date.now() - 1000) },
    );

    const response = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'inquiry-pay-expired')
      .send({ inquiryId: inquiry.body.id })
      .expect(400);

    expect(response.body.code).toBe('INQUIRY_EXPIRED');
    expect(await payments.count()).toBe(0);
    // Service method is still exported for later tickets.
    expect(typeof paymentService.pay).toBe('function');
  });
});
