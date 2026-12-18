import { randomUUID } from 'node:crypto';
import net, { AddressInfo } from 'node:net';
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
import { BillerGatewayFactory } from '../biller-integration/biller-gateway.factory';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import {
  AttemptOutcome,
  AttemptType,
  PaymentAttempt,
} from '../biller-integration/payment-attempt.entity';
import { FeesModule } from '../fees/fees.module';
import { AuditLog } from '../platform/audit/audit-log.entity';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { Payment, PaymentState } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import {
  PAYMENT_CLOCK,
  PaymentProcessingService,
} from './payment-processing.service';
import { startMockBillers, type RunningMockBillers } from '../../testing/mock-billers';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Condition not reached before timeout');
}

// Seams under test (issue #25, US-14/HC6/D-11):
// - TopUpNet adapter behind BillerGatewayFactory: accepted keeps SentToBiller.
// - Public POST /callbacks/topupnet -> ApplyBillerResult, with settlement on
//   success and Failed -> Refunded auto-refund on failure.
// - Duplicate callback is ignored and logged; unknown reference is 404 and
//   logged.
// - Mock TopUpNet controls: configurable callback delay, DUPCB duplicate,
//   phone ending 0000 -> failed.
// - D-11: no callback in 30 minutes moves SentToBiller -> Unknown.
describeIfInfra('TopUpNet async accept + callbacks (integration, US-14/HC6)', () => {
  let app: INestApplication;
  let payments: Repository<Payment>;
  let events: Repository<PaymentEvent>;
  let attempts: Repository<PaymentAttempt>;
  let ledger: Repository<LedgerEntry>;
  let audits: Repository<AuditLog>;
  let dataSource: DataSource;
  let walletService: AccountsWalletService;
  let catalogService: BillerCatalogService;
  let paymentService: PaymentProcessingService;
  let mockBillers: RunningMockBillers;
  let now: Date;
  let stubGateway: {
    inquire: jest.Mock;
    pay: jest.Mock;
    requery: jest.Mock;
  } | null;
  let realFactory: BillerGatewayFactory;

  const previousTopUpNetBaseUrl = process.env.TOPUPNET_BASE_URL;
  const previousTopUpNetCallbackUrl = process.env.TOPUPNET_CALLBACK_URL;

  beforeAll(async () => {
    now = new Date('2026-12-18T10:00:00.000Z');
    stubGateway = null;
    mockBillers = await startMockBillers();
    const port = await getFreePort();
    const callbackUrl = `http://127.0.0.1:${port}/callbacks/topupnet`;
    process.env.TOPUPNET_BASE_URL = mockBillers.baseUrl;
    process.env.TOPUPNET_CALLBACK_URL = callbackUrl;

    realFactory = new BillerGatewayFactory({
      electrocoBaseUrl: mockBillers.baseUrl,
      aquacoBaseUrl: mockBillers.baseUrl,
      topupnetBaseUrl: mockBillers.baseUrl,
      topupnetCallbackUrl: callbackUrl,
      electrocoTimeoutMs: 1000,
      aquacoTimeoutMs: 1000,
      topupnetTimeoutMs: 1000,
      electrocoApiVersion: 'v1',
    });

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
      .useValue({
        forBiller: (code: string) =>
          stubGateway ? stubGateway : realFactory.forBiller(code),
      })
      .overrideProvider(PAYMENT_CLOCK)
      .useValue({ now: () => new Date(now) })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.listen(port, '127.0.0.1');
    payments = app.get(getRepositoryToken(Payment));
    events = app.get(getRepositoryToken(PaymentEvent));
    attempts = app.get(getRepositoryToken(PaymentAttempt));
    ledger = app.get(getRepositoryToken(LedgerEntry));
    audits = app.get(getRepositoryToken(AuditLog));
    dataSource = app.get(DataSource);
    walletService = app.get(AccountsWalletService);
    catalogService = app.get(BillerCatalogService);
    paymentService = app.get(PaymentProcessingService);
  });

  afterAll(async () => {
    if (previousTopUpNetBaseUrl === undefined) {
      delete process.env.TOPUPNET_BASE_URL;
    } else {
      process.env.TOPUPNET_BASE_URL = previousTopUpNetBaseUrl;
    }
    if (previousTopUpNetCallbackUrl === undefined) {
      delete process.env.TOPUPNET_CALLBACK_URL;
    } else {
      process.env.TOPUPNET_CALLBACK_URL = previousTopUpNetCallbackUrl;
    }
    await app?.close();
    await mockBillers?.stop();
  });

  beforeEach(async () => {
    stubGateway = null;
    now = new Date('2026-12-18T10:00:00.000Z');
    await fetch(`${mockBillers.baseUrl}/mock/reset`, { method: 'POST' });
    await dataSource.query(
      'TRUNCATE "payment_attempts", "payment_events", "payments", "inquiries", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
    await dataSource.query(
      'DELETE FROM "biller_services"; DELETE FROM "billers"',
    );
  });

  async function registerFundedUser(
    amount: string,
  ): Promise<{ token: string; userId: string; walletId: string }> {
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

  async function createTopUpNetService(): Promise<string> {
    const biller = await catalogService.createBiller({
      name: 'TopUpNet',
      code: 'TOPUPNET',
    });
    const service = await catalogService.createService(biller.id, {
      name: 'Mobile top-up',
      code: 'MOBILE_TOPUP',
      category: 'MOBILE',
      requiredFields: ['phoneNumber'],
    });
    return service.id;
  }

  async function payTopUpNet(
    token: string,
    billerServiceId: string,
    accountRef: string,
    idempotencyKey = `tu-${randomUUID()}`,
  ) {
    const inquiry = await request(app.getHttpServer())
      .post('/inquiries')
      .set('Authorization', `Bearer ${token}`)
      .send({ billerServiceId, accountRef })
      .expect(201);
    expect(inquiry.body).toMatchObject({
      amount: '100.00',
      fee: '1.50',
      total: '101.50',
    });
    const paid = await request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ inquiryId: inquiry.body.id })
      .expect(201);
    return { inquiry: inquiry.body, paid: paid.body };
  }

  it('US-14: accepted keeps SentToBiller, and a success callback completes and settles the payment', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createTopUpNetService();

    const { paid } = await payTopUpNet(
      user.token,
      billerServiceId,
      '01012345678',
    );
    expect(paid.state).toBe(PaymentState.SentToBiller);

    const payment = await payments.findOneByOrFail({
      reference: paid.reference,
    });
    await waitFor(async () => {
      const current = await payments.findOneByOrFail({ id: payment.id });
      return current.state === PaymentState.Completed;
    });

    const paymentEvents = await events.find({
      where: { paymentId: payment.id },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    expect(paymentEvents.map((e) => e.toState)).toEqual([
      PaymentState.FundsHeld,
      PaymentState.SentToBiller,
      PaymentState.Completed,
    ]);

    expect(await walletService.getBalance(user.walletId)).toEqual({
      available: '898.50',
      held: '0.00',
    });

    const paymentLedger = await ledger.find({
      where: { paymentId: payment.id },
    });
    expect(paymentLedger.map((entry) => entry.type).sort()).toEqual([
      'HOLD',
      'HOLD',
      'SETTLEMENT',
      'SETTLEMENT',
      'SETTLEMENT',
    ]);
    const sum = await dataSource.query(
      'SELECT COALESCE(SUM(amount), 0) AS sum FROM ledger_entries WHERE payment_id = $1',
      [payment.id],
    );
    expect(sum[0].sum).toBe('0.00');

    const attemptRows = await attempts.find({
      where: { paymentId: payment.id },
    });
    expect(
      attemptRows.map((row) => [row.attemptType, row.outcome]),
    ).toEqual(
      expect.arrayContaining([
        [AttemptType.SEND, AttemptOutcome.ACCEPTED],
        [AttemptType.CALLBACK, AttemptOutcome.CONFIRMED],
      ]),
    );
  });

  it('US-14/HC6: a duplicate success callback (DUPCB) changes nothing again and is logged', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createTopUpNetService();

    const { paid } = await payTopUpNet(
      user.token,
      billerServiceId,
      '010DUPCB123',
    );
    expect(paid.state).toBe(PaymentState.SentToBiller);
    const payment = await payments.findOneByOrFail({
      reference: paid.reference,
    });

    await waitFor(async () => {
      const current = await payments.findOneByOrFail({ id: payment.id });
      const callbackRows = await attempts.find({
        where: { paymentId: payment.id, attemptType: AttemptType.CALLBACK },
      });
      const duplicateAudit = await audits.count({
        where: { action: 'TOPUPNET_CALLBACK_DUPLICATE' },
      });
      return (
        current.state === PaymentState.Completed &&
        callbackRows.length >= 2 &&
        duplicateAudit >= 1
      );
    });

    const completedEvents = await events.count({
      where: { paymentId: payment.id, toState: PaymentState.Completed },
    });
    expect(completedEvents).toBe(1);

    const callbackRows = await attempts.find({
      where: { paymentId: payment.id, attemptType: AttemptType.CALLBACK },
    });
    expect(callbackRows).toHaveLength(2);
    expect(
      callbackRows.some(
        (row) => (row.responsePayload as { duplicate?: boolean })?.duplicate === true,
      ),
    ).toBe(true);
    expect(callbackRows.map((row) => row.outcome).sort()).toEqual(
      [AttemptOutcome.CONFIRMED, AttemptOutcome.DUPLICATE].sort(),
    );

    const duplicateAudit = await audits.find({
      where: { action: 'TOPUPNET_CALLBACK_DUPLICATE' },
    });
    expect(duplicateAudit).toHaveLength(1);
    expect(duplicateAudit[0].entityId).toBe(payment.id);

    expect(await walletService.getBalance(user.walletId)).toEqual({
      available: '898.50',
      held: '0.00',
    });
  });

  it('US-14: a callback with an unknown reference is rejected with 404 and logged', async () => {
    const reference = `PAY-${randomUUID()}`;
    const response = await request(app.getHttpServer())
      .post('/callbacks/topupnet')
      .send({ reference, status: 'success' })
      .expect(404);
    expect(String(response.body.message ?? '')).toMatch(/not found/i);

    const rejectedAudit = await audits.find({
      where: { action: 'TOPUPNET_CALLBACK_UNKNOWN_REFERENCE' },
    });
    expect(rejectedAudit).toHaveLength(1);
    expect(rejectedAudit[0].entityId).toBe(reference);
    expect(rejectedAudit[0].details).toMatchObject({ reference, status: 'success' });
  });

  it('US-14: phone ending 0000 gets a failed callback and auto-refunds the held funds', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createTopUpNetService();

    const { paid } = await payTopUpNet(
      user.token,
      billerServiceId,
      '01012340000',
    );
    expect(paid.state).toBe(PaymentState.SentToBiller);
    const payment = await payments.findOneByOrFail({
      reference: paid.reference,
    });

    await waitFor(async () => {
      const current = await payments.findOneByOrFail({ id: payment.id });
      return current.state === PaymentState.Refunded;
    });

    const paymentEvents = await events.find({
      where: { paymentId: payment.id },
    });
    // Failed and Refunded share one transaction timestamp; do not rely on
    // UUID tie-break order between them.
    expect(paymentEvents.map((e) => e.toState).sort()).toEqual(
      [
        PaymentState.FundsHeld,
        PaymentState.SentToBiller,
        PaymentState.Failed,
        PaymentState.Refunded,
      ].sort(),
    );
    expect(
      paymentEvents.find((e) => e.toState === PaymentState.Failed)?.reason,
    ).toBe('TOPUPNET_FAILED');
    expect(await walletService.getBalance(user.walletId)).toEqual({
      available: '1000.00',
      held: '0.00',
    });

    const callbackRows = await attempts.find({
      where: { paymentId: payment.id, attemptType: AttemptType.CALLBACK },
    });
    expect(callbackRows).toHaveLength(1);
    expect(callbackRows[0].outcome).toBe(AttemptOutcome.REFUSED);
  });

  it('D-11: accepted with no callback in 30 minutes becomes Unknown and schedules a requery', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createTopUpNetService();
    stubGateway = {
      inquire: jest.fn().mockResolvedValue({
        amount: '100.00',
        billerReference: 'TU-BILL-STUB',
      }),
      pay: jest.fn().mockResolvedValue({
        outcome: 'ACCEPTED',
        billerReference: 'TU-PAY-STUB',
      }),
      requery: jest.fn().mockResolvedValue({ outcome: 'TIMEOUT' }),
    };

    const { paid } = await payTopUpNet(
      user.token,
      billerServiceId,
      '01012345678',
    );
    expect(paid.state).toBe(PaymentState.SentToBiller);

    const accepted = await payments.findOneByOrFail({
      reference: paid.reference,
    });
    expect(accepted.nextRequeryAt).toEqual(
      new Date('2026-12-18T10:30:00.000Z'),
    );

    now = new Date('2026-12-18T10:31:00.000Z');
    await paymentService.processDueRequeries();

    const timedOut = await payments.findOneByOrFail({ id: accepted.id });
    expect(timedOut.state).toBe(PaymentState.Unknown);
    expect(timedOut.nextRequeryAt).toEqual(new Date('2026-12-18T10:32:00.000Z'));
    expect(stubGateway.requery).not.toHaveBeenCalled();

    expect(await walletService.getBalance(user.walletId)).toEqual({
      available: '898.50',
      held: '101.50',
    });
  });

  it('D-11: recovers a SentToBiller payment whose callback schedule was never persisted', async () => {
    const user = await registerFundedUser('1000.00');
    const billerServiceId = await createTopUpNetService();
    stubGateway = {
      inquire: jest.fn().mockResolvedValue({
        amount: '100.00',
        billerReference: 'TU-BILL-STUB',
      }),
      pay: jest.fn().mockResolvedValue({
        outcome: 'ACCEPTED',
        billerReference: 'TU-PAY-STUB',
      }),
      requery: jest.fn().mockResolvedValue({ outcome: 'TIMEOUT' }),
    };

    const { paid } = await payTopUpNet(
      user.token,
      billerServiceId,
      '01012345678',
    );
    const accepted = await payments.findOneByOrFail({
      reference: paid.reference,
    });
    await dataSource.query(
      'UPDATE payments SET next_requery_at = NULL, updated_at = $2 WHERE id = $1',
      [accepted.id, '2026-12-18T09:30:00.000Z'],
    );

    now = new Date('2026-12-18T10:31:00.000Z');
    await paymentService.processDueRequeries();

    const timedOut = await payments.findOneByOrFail({ id: accepted.id });
    expect(timedOut.state).toBe(PaymentState.Unknown);
    expect(timedOut.nextRequeryAt).toEqual(new Date('2026-12-18T10:32:00.000Z'));
  });
});
