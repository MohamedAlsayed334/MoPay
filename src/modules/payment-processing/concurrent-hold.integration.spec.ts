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
import { AuditLog } from '../platform/audit/audit-log.entity';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { Payment, PaymentState } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import { PaymentProcessingService } from './payment-processing.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

// T12 / US-31 / HC4: concurrent holds on one wallet must not overspend.
// Wallet-row locking (SELECT ... FOR UPDATE) plus the atomic hold and
// payment transition mean one payment reaches FundsHeld and the other is
// Rejected with INSUFFICIENT_FUNDS; available never goes below zero.
describeIfInfra('Concurrent wallet holds (integration, T12/US-31/HC4)', () => {
  let app: INestApplication;
  let payments: Repository<Payment>;
  let events: Repository<PaymentEvent>;
  let ledger: Repository<LedgerEntry>;
  let audits: Repository<AuditLog>;
  let dataSource: DataSource;
  let paymentService: PaymentProcessingService;
  let walletService: AccountsWalletService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        AccountsWalletModule,
        PaymentProcessingModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    payments = app.get(getRepositoryToken(Payment));
    events = app.get(getRepositoryToken(PaymentEvent));
    ledger = app.get(getRepositoryToken(LedgerEntry));
    audits = app.get(getRepositoryToken(AuditLog));
    dataSource = app.get(DataSource);
    paymentService = app.get(PaymentProcessingService);
    walletService = app.get(AccountsWalletService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "payment_events", "payments", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
  });

  async function registerFundedWallet(amount: string): Promise<{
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
    return { userId, walletId };
  }

  async function createPaymentFor(
    userId: string,
    walletId: string,
    accountRef: string,
  ): Promise<Payment> {
    return paymentService.createPayment({
      initiatedByUserId: userId,
      payerWalletId: walletId,
      billerServiceId: randomUUID(),
      accountRef,
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });
  }

  it('US-31/HC4: with 400.00 available, two concurrent 352.50 payments yield one FundsHeld and one Rejected INSUFFICIENT_FUNDS, and available never goes below 0', async () => {
    const { userId, walletId } = await registerFundedWallet('400.00');
    const first = await createPaymentFor(userId, walletId, 'METER-001');
    const second = await createPaymentFor(userId, walletId, 'METER-002');

    const [firstResult, secondResult] = await Promise.all([
      paymentService.holdForPayment(first.id),
      paymentService.holdForPayment(second.id),
    ]);

    const results = [firstResult, secondResult];
    const held = results.filter((p) => p.state === PaymentState.FundsHeld);
    const rejected = results.filter((p) => p.state === PaymentState.Rejected);
    expect(held).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBe('INSUFFICIENT_FUNDS');

    const balance = await walletService.getBalance(walletId);
    expect(balance).toEqual({ available: '47.50', held: '352.50' });

    // Only the winning payment moved money; the rejected one has no hold.
    const rows = await ledger.find({ where: { paymentId: rejected[0].id } });
    expect(rows).toHaveLength(0);
    const winningRows = await ledger.find({ where: { paymentId: held[0].id } });
    expect(winningRows).toHaveLength(2);

    // Each payment recorded its own transition event.
    expect(
      await events.count({
        where: { paymentId: held[0].id, fromState: PaymentState.Initiated, toState: PaymentState.FundsHeld },
      }),
    ).toBe(1);
    expect(
      await events.count({
        where: { paymentId: rejected[0].id, fromState: PaymentState.Initiated, toState: PaymentState.Rejected },
      }),
    ).toBe(1);

    // The stored payment rows agree with the returned views.
    const storedHeld = await payments.findOneByOrFail({ id: held[0].id });
    const storedRejected = await payments.findOneByOrFail({ id: rejected[0].id });
    expect(storedHeld.state).toBe(PaymentState.FundsHeld);
    expect(storedRejected.state).toBe(PaymentState.Rejected);
    expect(storedRejected.reason).toBe('INSUFFICIENT_FUNDS');
  });

  it('does not hold the same payment twice', async () => {
    const { userId, walletId } = await registerFundedWallet('1000.00');
    const payment = await createPaymentFor(userId, walletId, 'METER-003');

    await paymentService.holdForPayment(payment.id);
    await expect(paymentService.holdForPayment(payment.id)).rejects.toThrow(
      /only an Initiated payment|not allowed|already/i,
    );

    expect(await walletService.getBalance(walletId)).toEqual({
      available: '647.50',
      held: '352.50',
    });
    expect(await ledger.count({ where: { paymentId: payment.id } })).toBe(2);
  });
});
