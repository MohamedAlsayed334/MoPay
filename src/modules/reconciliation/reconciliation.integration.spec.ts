import { randomUUID } from 'node:crypto';
import net, { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { startMockBillers, type RunningMockBillers } from '../../testing/mock-billers';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { AuthModule } from '../auth/auth.module';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import { PaymentState } from '../payment-processing/payment.entity';
import { PaymentEvent } from '../payment-processing/payment-event.entity';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module';
import { PaymentProcessingService } from '../payment-processing/payment-processing.service';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { StreamMessage } from '../platform/redis/event-stream.port';
import { SettlementFile } from './settlement-file.entity';
import {
  ReconciliationItem,
  ReconciliationItemResult,
} from './reconciliation-item.entity';
import { ReconciliationConsumerService } from './reconciliation-consumer.service';
import { ReconciliationModule } from './reconciliation.module';
import { ReconciliationService } from './reconciliation.service';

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

// Seams under test (issue #28, T18, US-26/HC7/D-12):
// - Reconciliation consumer projects enriched events into its own view.
// - Reconciliation fetches normalised settlement records through the
//   Biller Integration fetchSettlement(date) port (mock ElectroCo CSV).
// - Matching records count as MATCHED; a settlement line for a Failed
//   payment is flagged MISMATCH; an Unknown payment absent from the file is
//   resolved through the internal monolith command (shared secret) so it
//   becomes Failed then Refunded when the hold is released.
describeIfInfra('Reconciliation worker + settlement compare (integration, T18)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let mockBillers: RunningMockBillers;
  let wallets: AccountsWalletService;
  let payments: PaymentProcessingService;
  let reconciliation: ReconciliationService;
  let consumer: ReconciliationConsumerService;
  let items: Repository<ReconciliationItem>;
  let settlementFiles: Repository<SettlementFile>;

  const previousEnv: Record<string, string | undefined> = {};
  const internalSecret = 'test-internal-command-secret';

  beforeAll(async () => {
    mockBillers = await startMockBillers();
    const appPort = await getFreePort();
    const env = {
      ELECTROCO_BASE_URL: mockBillers.baseUrl,
      ELECTROCO_API_VERSION: 'v1',
      INTERNAL_COMMAND_BASE_URL: `http://127.0.0.1:${appPort}`,
      INTERNAL_COMMAND_SECRET: internalSecret,
    };
    for (const [key, value] of Object.entries(env)) {
      previousEnv[key] = process.env[key];
      process.env[key] = value;
    }

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        AccountsWalletModule,
        BillerIntegrationModule,
        PaymentProcessingModule,
        ReconciliationModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.listen(appPort, '127.0.0.1');

    dataSource = app.get(DataSource);
    wallets = app.get(AccountsWalletService);
    payments = app.get(PaymentProcessingService);
    reconciliation = app.get(ReconciliationService);
    consumer = app.get(ReconciliationConsumerService);
    items = app.get(getRepositoryToken(ReconciliationItem));
    settlementFiles = app.get(getRepositoryToken(SettlementFile));
  }, 30000);

  afterAll(async () => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await app?.close();
    await mockBillers?.stop();
  });

  beforeEach(async () => {
    await fetch(`${mockBillers.baseUrl}/mock/reset`, { method: 'POST' });
    await dataSource.query(
      'TRUNCATE "reconciliation_items", "settlement_files", "reconciliation_payment_view", "reconciliation_inbox", "outbox_events", "payment_attempts", "payment_events", "payments", "inquiries", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
  });

  async function seedProjectedPayment(params: {
    reference: string;
    state: PaymentState;
    amount?: string;
  }): Promise<{ paymentId: string; userId: string; walletId: string; reference: string }> {
    const amount = params.amount ?? '350.00';
    const total = '352.50';
    const customer = await wallets.registerCustomer({
      phone: `+2010${Math.floor(10000000 + Math.random() * 89999999)}`,
      passwordHash: 'hash',
    });
    await wallets.topUpCard({ ownerUserId: customer.userId, amount: '1000.00' });
    const payment = await payments.createPayment({
      initiatedByUserId: customer.userId,
      payerWalletId: customer.walletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-RECON',
      amount,
      fee: '2.50',
      total,
      reference: params.reference,
    });

    if (params.state === PaymentState.Unknown) {
      await wallets.hold({
        walletId: customer.walletId,
        amount: total,
        paymentId: payment.id,
        transactionId: randomUUID(),
        actorUserId: customer.userId,
        reason: 'payment hold',
      });
    }

    const path: PaymentState[] =
      params.state === PaymentState.Failed
        ? [
            PaymentState.FundsHeld,
            PaymentState.SentToBiller,
            PaymentState.Failed,
          ]
        : params.state === PaymentState.Completed
          ? [
              PaymentState.FundsHeld,
              PaymentState.SentToBiller,
              PaymentState.Completed,
            ]
          : [
              PaymentState.FundsHeld,
              PaymentState.SentToBiller,
              PaymentState.Unknown,
            ];
    for (const to of path) {
      await payments.transition(payment.id, { to, reason: `seed ${to}` });
    }

    const eventMessage: StreamMessage = {
      id: '1-0',
      eventType: `Payment${params.state}`,
      payload: {
        event_id: randomUUID(),
        occurred_at: new Date().toISOString(),
        payment_reference: params.reference,
        requester_user_id: customer.userId,
        payer_wallet_id: customer.walletId,
        biller_service_id: payment.billerServiceId,
        amount,
        fee: '2.50',
        total,
        state: params.state,
        reason: null,
        notification_target: { phone: '+201000000001' },
      },
    };
    await consumer.handleEvent(eventMessage);
    return {
      paymentId: payment.id,
      userId: customer.userId,
      walletId: customer.walletId,
      reference: params.reference,
    };
  }

  async function injectSettlement(
    lines: Array<{ reference: string; meterNumber: string; amount: string; paidAt: string }>,
  ): Promise<void> {
    const response = await fetch(`${mockBillers.baseUrl}/mock/electroco/settlement`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lines }),
    });
    expect(response.ok).toBe(true);
  }

  const businessDate = '2026-12-18';

  it('US-26/HC7: a settlement file listing a payment PayLink has as Failed is flagged MISMATCH in the report', async () => {
    const seeded = await seedProjectedPayment({
      reference: 'PAY-FAIL-1',
      state: PaymentState.Failed,
    });
    await injectSettlement([
      {
        reference: 'PAY-FAIL-1',
        meterNumber: 'METER-RECON',
        amount: '350.00',
        paidAt: `${businessDate}T10:00:00.000Z`,
      },
    ]);

    const report = await reconciliation.runReconciliation(businessDate, 'ELECTROCO');

    expect(report.mismatched).toBeGreaterThanOrEqual(1);
    expect(report.matched).toBe(0);
    expect(report.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          paymentReference: 'PAY-FAIL-1',
          result: ReconciliationItemResult.MISMATCH,
        }),
      ]),
    );

    const stored = await items.find({ where: { paymentReference: 'PAY-FAIL-1' } });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      result: ReconciliationItemResult.MISMATCH,
      paylinkState: PaymentState.Failed,
    });
    const files = await settlementFiles.find();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ businessDate, rowCount: 1 });

    const payment = await dataSource.query(
      'SELECT state FROM "payments" WHERE id = $1',
      [seeded.paymentId],
    );
    expect(payment[0].state).toBe(PaymentState.Failed);
  });

  it('US-26: an Unknown payment absent from the settlement file becomes Failed, then Refunded when the hold is released', async () => {
    const seeded = await seedProjectedPayment({
      reference: 'PAY-UNK-1',
      state: PaymentState.Unknown,
    });
    // Settlement file exists for the date but does not list PAY-UNK-1.
    await injectSettlement([
      {
        reference: 'PAY-OTHER-1',
        meterNumber: 'METER-OTHER',
        amount: '100.00',
        paidAt: `${businessDate}T11:00:00.000Z`,
      },
    ]);

    const report = await reconciliation.runReconciliation(businessDate, 'ELECTROCO');

    const payment = await dataSource.query(
      'SELECT state FROM "payments" WHERE id = $1',
      [seeded.paymentId],
    );
    expect(payment[0].state).toBe(PaymentState.Refunded);

    const events = await dataSource.getRepository(PaymentEvent).find({
      where: { paymentId: seeded.paymentId },
      order: { createdAt: 'ASC' },
    });
    const toStates = events.map((event) => event.toState);
    expect(toStates).toEqual(
      expect.arrayContaining([PaymentState.Failed, PaymentState.Refunded]),
    );

    expect(await wallets.getBalance(seeded.walletId)).toEqual({
      available: '1000.00',
      held: '0.00',
    });

    expect(report.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          paymentReference: 'PAY-UNK-1',
          paylinkState: PaymentState.Unknown,
          result: ReconciliationItemResult.MISMATCH,
        }),
      ]),
    );
  });

  it('US-26: matching settlement records are counted as MATCHED', async () => {
    await seedProjectedPayment({
      reference: 'PAY-OK-1',
      state: PaymentState.Completed,
      amount: '350.00',
    });
    await injectSettlement([
      {
        reference: 'PAY-OK-1',
        meterNumber: 'METER-RECON',
        amount: '350.00',
        paidAt: `${businessDate}T12:00:00.000Z`,
      },
    ]);

    const report = await reconciliation.runReconciliation(businessDate, 'ELECTROCO');

    expect(report.matched).toBe(1);
    expect(report.mismatched).toBe(0);
    expect(report.items).toEqual([
      expect.objectContaining({
        paymentReference: 'PAY-OK-1',
        result: ReconciliationItemResult.MATCHED,
      }),
    ]);
    const stored = await items.find({ where: { paymentReference: 'PAY-OK-1' } });
    expect(stored).toHaveLength(1);
    expect(stored[0].result).toBe(ReconciliationItemResult.MATCHED);
  });

  it('the internal reconciliation command rejects missing or wrong shared secrets', async () => {
    await request(app.getHttpServer())
      .post('/internal/payments/PAY-X/biller-result')
      .send({ outcome: 'REFUSED', reason: 'not in settlement' })
      .expect(401);

    await request(app.getHttpServer())
      .post('/internal/payments/PAY-X/biller-result')
      .set('x-internal-secret', 'wrong-secret')
      .send({ outcome: 'REFUSED', reason: 'not in settlement' })
      .expect(401);
  });
});
