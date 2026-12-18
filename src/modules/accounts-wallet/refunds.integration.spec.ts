import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import {
  BILLER_CLEARING_SYSTEM_CODE,
  FEE_INCOME_SYSTEM_CODE,
} from '../accounts-wallet/wallet.entity';
import { AuthModule } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { User } from '../auth/user.entity';
import { UserRole } from '../auth/user-role.enum';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import { PaymentState } from '../payment-processing/payment.entity';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module';
import { PaymentProcessingService } from '../payment-processing/payment-processing.service';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { Refund, RefundStatus } from './refund.entity';
import { SupportModule } from '../support/support.module';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Refund completed payment (integration, T28/US-27/D-9)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let users: Repository<User>;
  let refunds: Repository<Refund>;
  let wallets: AccountsWalletService;
  let payments: PaymentProcessingService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        AccountsWalletModule,
        PaymentProcessingModule,
        BillerIntegrationModule,
        SupportModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get(DataSource);
    users = app.get(getRepositoryToken(User));
    refunds = app.get(getRepositoryToken(Refund));
    wallets = app.get(AccountsWalletService);
    payments = app.get(PaymentProcessingService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "refunds", "payment_events", "payments", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
  });

  async function loginAs(
    phone: string,
    role: UserRole,
    passwordHash: string,
  ): Promise<{ token: string; userId: string }> {
    const user = await users.save(
      users.create({
        phone,
        passwordHash,
        role,
      }),
    );
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone, password: 'refund-password' })
      .expect(200);
    return { token: login.body.accessToken as string, userId: user.id };
  }

  async function createCompletedPayment(): Promise<{
    reference: string;
    paymentId: string;
    customerUserId: string;
    customerWalletId: string;
    customerToken: string;
  }> {
    const phone = `+2010${randomUUID().slice(0, 8)}`;
    const passwordHash = hashPassword('refund-password');
    const customer = await wallets.registerCustomer({ phone, passwordHash });
    await wallets.topUpCard({
      ownerUserId: customer.userId,
      amount: '500.00',
    });
    const payment = await payments.createPayment({
      initiatedByUserId: customer.userId,
      payerWalletId: customer.walletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-REFUND-1',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });
    await payments.transition(payment.id, {
      to: PaymentState.FundsHeld,
      reason: 'funds held',
    });
    await wallets.hold({
      walletId: customer.walletId,
      amount: '352.50',
      paymentId: payment.id,
      transactionId: randomUUID(),
      actorUserId: customer.userId,
    });
    await payments.transition(payment.id, {
      to: PaymentState.SentToBiller,
      reason: 'sent to biller',
    });
    await payments.resolveBillerResultFromReconciliation({
      reference: payment.reference,
      outcome: 'CONFIRMED',
      reason: 'biller confirmed payment',
    });

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone, password: 'refund-password' })
      .expect(200);
    return {
      reference: payment.reference,
      paymentId: payment.id,
      customerUserId: customer.userId,
      customerWalletId: customer.walletId,
      customerToken: login.body.accessToken as string,
    };
  }

  async function seedAgentCommission(
    paymentId: string,
    commission: string,
  ): Promise<{ agentUserId: string; agentWalletId: string }> {
    const agent = await wallets.registerCustomer({
      phone: `+2011${randomUUID().slice(0, 8)}`,
      passwordHash: hashPassword('refund-password'),
    });
    await wallets.topUpCard({
      ownerUserId: agent.userId,
      amount: '0.50',
    });
    const feeIncomeWalletId =
      await wallets.getSystemWalletId(FEE_INCOME_SYSTEM_CODE);
    const transactionId = randomUUID();
    await dataSource.query(
      `INSERT INTO "ledger_entries"
        ("transaction_id", "wallet_id", "bucket", "amount", "type", "payment_id", "refund_id")
       VALUES
        ($1, $2, 'AVAILABLE', $3, 'COMMISSION', $4, NULL),
        ($1, $5, 'AVAILABLE', $6, 'COMMISSION', $4, NULL)`,
      [
        transactionId,
        agent.walletId,
        commission,
        paymentId,
        feeIncomeWalletId,
        `-${commission}`,
      ],
    );
    return { agentUserId: agent.userId, agentWalletId: agent.walletId };
  }

  async function supportToken(): Promise<string> {
    const support = await loginAs(
      `+2020${randomUUID().slice(0, 8)}`,
      UserRole.SUPPORT,
      hashPassword('refund-password'),
    );
    return support.token;
  }

  it('US-27: request creates PENDING refund and moves no money; payment stays Completed', async () => {
    const payment = await createCompletedPayment();
    const before = await dataSource.query(
      'SELECT COUNT(*)::int AS count FROM ledger_entries',
    );

    const response = await request(app.getHttpServer())
      .post(`/payments/${payment.reference}/refunds`)
      .set('Authorization', `Bearer ${payment.customerToken}`)
      .send({ reason: 'paid the wrong bill' })
      .expect(201);

    expect(response.body).toMatchObject({
      paymentId: payment.paymentId,
      requestedByUserId: payment.customerUserId,
      status: RefundStatus.PENDING,
      amount: '350.00',
      feeAmount: '2.50',
      reason: 'paid the wrong bill',
    });
    expect(response.body.decidedAt).toBeNull();

    const after = await dataSource.query(
      'SELECT COUNT(*)::int AS count FROM ledger_entries',
    );
    expect(after[0].count).toBe(before[0].count);
    const stored = await refunds.findOneByOrFail({ id: response.body.id });
    expect(stored.status).toBe(RefundStatus.PENDING);
    const payRow = await dataSource.query(
      'SELECT state FROM payments WHERE id = $1',
      [payment.paymentId],
    );
    expect(payRow[0].state).toBe(PaymentState.Completed);

    // A second open refund for the same payment is refused.
    await request(app.getHttpServer())
      .post(`/payments/${payment.reference}/refunds`)
      .set('Authorization', `Bearer ${payment.customerToken}`)
      .send({})
      .expect(409);
  });

  it('US-27: another user cannot request a refund and only Completed payments qualify', async () => {
    const payment = await createCompletedPayment();
    const other = await loginAs(
      `+2012${randomUUID().slice(0, 8)}`,
      UserRole.CUSTOMER,
      hashPassword('refund-password'),
    );
    await request(app.getHttpServer())
      .post(`/payments/${payment.reference}/refunds`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({})
      .expect(404);

    const initiated = await payments.createPayment({
      initiatedByUserId: payment.customerUserId,
      payerWalletId: payment.customerWalletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-NOT-DONE',
      amount: '100.00',
      fee: '1.00',
      total: '101.00',
    });
    await request(app.getHttpServer())
      .post(`/payments/${initiated.reference}/refunds`)
      .set('Authorization', `Bearer ${payment.customerToken}`)
      .send({})
      .expect(400);
  });

  it('US-27: support approval without commission returns amount plus fee to the payer', async () => {
    const payment = await createCompletedPayment();
    const support = await supportToken();
    const requested = await request(app.getHttpServer())
      .post(`/payments/${payment.reference}/refunds`)
      .set('Authorization', `Bearer ${payment.customerToken}`)
      .send({})
      .expect(201);

    await request(app.getHttpServer())
      .post(`/support/refunds/${requested.body.id}/approve`)
      .set('Authorization', `Bearer ${support}`)
      .expect(200);

    const customerView = await wallets.getWalletView(payment.customerUserId);
    expect(customerView.available).toBe('500.00');
    const billerWalletId =
      await wallets.getSystemWalletId(BILLER_CLEARING_SYSTEM_CODE);
    const feeIncomeWalletId =
      await wallets.getSystemWalletId(FEE_INCOME_SYSTEM_CODE);
    expect((await wallets.getBalance(billerWalletId)).available).toBe('0.00');
    expect((await wallets.getBalance(feeIncomeWalletId)).available).toBe('0.00');
    const refundRows = await dataSource.query(
      `SELECT amount FROM ledger_entries
       WHERE payment_id = $1 AND type = 'REFUND'`,
      [payment.paymentId],
    );
    expect(refundRows).toHaveLength(3);
    const sum = refundRows.reduce(
      (acc: number, r: { amount: string }) =>
        acc + Math.round(Number(r.amount) * 100),
      0,
    );
    expect(sum).toBe(0);
    const payRow = await dataSource.query(
      'SELECT state FROM payments WHERE id = $1',
      [payment.paymentId],
    );
    expect(payRow[0].state).toBe(PaymentState.Completed);
  });

  it('US-27/D-9: support approval returns amount plus fee, reverses commission, and keeps payment Completed', async () => {
    const payment = await createCompletedPayment();
    const agent = await seedAgentCommission(payment.paymentId, '1.00');
    const billerWalletId =
      await wallets.getSystemWalletId(BILLER_CLEARING_SYSTEM_CODE);
    const feeIncomeWalletId =
      await wallets.getSystemWalletId(FEE_INCOME_SYSTEM_CODE);
    const support = await supportToken();

    const requested = await request(app.getHttpServer())
      .post(`/payments/${payment.reference}/refunds`)
      .set('Authorization', `Bearer ${payment.customerToken}`)
      .send({ reason: 'wrong meter' })
      .expect(201);

    const eventsBefore = await dataSource.query(
      'SELECT COUNT(*)::int AS count FROM payment_events WHERE payment_id = $1',
      [payment.paymentId],
    );
    const ledgerBefore = await dataSource.query(
      'SELECT COUNT(*)::int AS count FROM ledger_entries',
    );

    const approved = await request(app.getHttpServer())
      .post(`/support/refunds/${requested.body.id}/approve`)
      .set('Authorization', `Bearer ${support}`)
      .expect(200);

    expect(approved.body.status).toBe(RefundStatus.APPROVED);
    expect(approved.body.decidedAt).not.toBeNull();
    expect(approved.body.decidedByUserId).not.toBeNull();

    // Payer got amount + fee back (500 - 352.50 + 352.50 = 500.00).
    const customerView = await wallets.getWalletView(payment.customerUserId);
    expect(customerView.available).toBe('500.00');
    expect(customerView.held).toBe('0.00');

    // Commission reversed from the agent wallet (0.50 + 1.00 - 1.00 = 0.50).
    const agentView = await wallets.getWalletView(agent.agentUserId);
    expect(agentView.available).toBe('0.50');

    // FEE_INCOME and BILLER_CLEARING net back to zero.
    expect((await wallets.getBalance(feeIncomeWalletId)).available).toBe('0.00');
    expect((await wallets.getBalance(billerWalletId)).available).toBe('0.00');

    const refundRows = await dataSource.query(
      `SELECT transaction_id, wallet_id, bucket, amount, type, refund_id
       FROM ledger_entries WHERE payment_id = $1 AND type = 'REFUND'
       ORDER BY wallet_id`,
      [payment.paymentId],
    );
    expect(refundRows).toHaveLength(4);
    expect(new Set(refundRows.map((r: { transaction_id: string }) => r.transaction_id)).size).toBe(1);
    expect(refundRows.every((r: { refund_id: string }) => r.refund_id === requested.body.id)).toBe(true);
    const sum = refundRows.reduce(
      (acc: number, r: { amount: string }) => acc + Math.round(Number(r.amount) * 100),
      0,
    );
    expect(sum).toBe(0);

    const eventsAfter = await dataSource.query(
      'SELECT COUNT(*)::int AS count FROM payment_events WHERE payment_id = $1',
      [payment.paymentId],
    );
    expect(eventsAfter[0].count).toBe(eventsBefore[0].count);

    const payRow = await dataSource.query(
      'SELECT state FROM payments WHERE id = $1',
      [payment.paymentId],
    );
    expect(payRow[0].state).toBe(PaymentState.Completed);

    // A second approval is refused and posts no more ledger rows.
    const ledgerAfter = await dataSource.query(
      'SELECT COUNT(*)::int AS count FROM ledger_entries',
    );
    expect(ledgerAfter[0].count).toBe(ledgerBefore[0].count + 4);
    await request(app.getHttpServer())
      .post(`/support/refunds/${requested.body.id}/approve`)
      .set('Authorization', `Bearer ${support}`)
      .expect(409);
    const ledgerAfterSecond = await dataSource.query(
      'SELECT COUNT(*)::int AS count FROM ledger_entries',
    );
    expect(ledgerAfterSecond[0].count).toBe(ledgerAfter[0].count);
  });

  it('D-9: blocks approval when the agent wallet cannot cover the commission reversal and keeps the refund PENDING', async () => {
    const payment = await createCompletedPayment();
    const agent = await seedAgentCommission(payment.paymentId, '1.00');
    const support = await supportToken();

    // Spend 0.80 of the agent's 1.50 available so 0.70 < 1.00 reversal.
    const sink = await wallets.registerCustomer({
      phone: `+2013${randomUUID().slice(0, 8)}`,
      passwordHash: hashPassword('refund-password'),
    });
    const spendTx = randomUUID();
    await dataSource.query(
      `INSERT INTO "ledger_entries"
        ("transaction_id", "wallet_id", "bucket", "amount", "type", "payment_id", "refund_id")
       VALUES
        ($1, $2, 'AVAILABLE', -0.80, 'TOPUP', NULL, NULL),
        ($1, $3, 'AVAILABLE', 0.80, 'TOPUP', NULL, NULL)`,
      [spendTx, agent.agentWalletId, sink.walletId],
    );

    const requested = await request(app.getHttpServer())
      .post(`/payments/${payment.reference}/refunds`)
      .set('Authorization', `Bearer ${payment.customerToken}`)
      .send({})
      .expect(201);

    const blocked = await request(app.getHttpServer())
      .post(`/support/refunds/${requested.body.id}/approve`)
      .set('Authorization', `Bearer ${support}`)
      .expect(409);
    expect(blocked.body.code).toBe('COMMISSION_REVERSAL_UNCOVERED');

    const stored = await refunds.findOneByOrFail({ id: requested.body.id });
    expect(stored.status).toBe(RefundStatus.PENDING);
    const refundRows = await dataSource.query(
      `SELECT COUNT(*)::int AS count FROM ledger_entries WHERE refund_id = $1`,
      [requested.body.id],
    );
    expect(refundRows[0].count).toBe(0);
    const customerView = await wallets.getWalletView(payment.customerUserId);
    expect(customerView.available).toBe('147.50');
  });

  it('US-27: support can reject a PENDING refund with no money moved, then a new request is allowed', async () => {
    const payment = await createCompletedPayment();
    const support = await supportToken();
    const requested = await request(app.getHttpServer())
      .post(`/payments/${payment.reference}/refunds`)
      .set('Authorization', `Bearer ${payment.customerToken}`)
      .send({})
      .expect(201);

    const rejected = await request(app.getHttpServer())
      .post(`/support/refunds/${requested.body.id}/reject`)
      .set('Authorization', `Bearer ${support}`)
      .send({ reason: 'outside refund window' })
      .expect(200);
    expect(rejected.body.status).toBe(RefundStatus.REJECTED);

    const customerView = await wallets.getWalletView(payment.customerUserId);
    expect(customerView.available).toBe('147.50');

    await request(app.getHttpServer())
      .post(`/payments/${payment.reference}/refunds`)
      .set('Authorization', `Bearer ${payment.customerToken}`)
      .send({ reason: 'second request' })
      .expect(201);
  });
});
