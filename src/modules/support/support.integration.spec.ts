import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { AuthModule } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { User } from '../auth/user.entity';
import { UserRole } from '../auth/user-role.enum';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import {
  AttemptOutcome,
  AttemptType,
  PaymentAttempt,
} from '../biller-integration/payment-attempt.entity';
import { PaymentState } from '../payment-processing/payment.entity';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module';
import { PaymentProcessingService } from '../payment-processing/payment-processing.service';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { SupportModule } from './support.module';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Support payment search and audit view (integration, T22)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let users: Repository<User>;
  let attempts: Repository<PaymentAttempt>;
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
    attempts = app.get(getRepositoryToken(PaymentAttempt));
    wallets = app.get(AccountsWalletService);
    payments = app.get(PaymentProcessingService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "payment_attempts", "payment_events", "payments", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
  });

  async function loginAs(phone: string, role: UserRole): Promise<string> {
    await users.save(
      users.create({
        phone,
        passwordHash: hashPassword('support-password'),
        role,
      }),
    );
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone, password: 'support-password' })
      .expect(200);
    return login.body.accessToken as string;
  }

  async function seedPayment(): Promise<{ reference: string; paymentId: string }> {
    const customer = await wallets.registerCustomer({
      phone: '+2010000000501',
      passwordHash: hashPassword('customer-password'),
    });
    await wallets.topUpCard({ ownerUserId: customer.userId, amount: '500.00' });
    const payment = await payments.createPayment({
      initiatedByUserId: customer.userId,
      payerWalletId: customer.walletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-2201',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });
    await wallets.hold({
      walletId: customer.walletId,
      amount: '352.50',
      paymentId: payment.id,
      transactionId: randomUUID(),
      actorUserId: customer.userId,
      reason: 'payment hold',
    });
    await payments.transition(payment.id, {
      to: PaymentState.FundsHeld,
      reason: 'fraud checks pass and wallet has enough funds',
      actorUserId: customer.userId,
    });
    await attempts.save(
      attempts.create({
        paymentId: payment.id,
        attemptType: AttemptType.SEND,
        requestPayload: { reference: payment.reference },
        responsePayload: { status: 'CONFIRMED' },
        billerErrorCode: null,
        outcome: AttemptOutcome.CONFIRMED,
        durationMs: 120,
      }),
    );
    return { reference: payment.reference, paymentId: payment.id };
  }

  it('US-20: support finds a payment by reference with events, ledger entries and biller exchanges', async () => {
    const supportToken = await loginAs('+2010000000502', UserRole.SUPPORT);
    const { reference, paymentId } = await seedPayment();

    const response = await request(app.getHttpServer())
      .get(`/support/payments/${reference}`)
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(200);

    expect(response.body.payment).toMatchObject({
      id: paymentId,
      reference,
      state: 'FundsHeld',
    });
    expect(response.body.events).toHaveLength(1);
    expect(response.body.events[0]).toMatchObject({
      fromState: 'Initiated',
      toState: 'FundsHeld',
    });
    expect(response.body.ledgerEntries).toHaveLength(2);
    expect(response.body.ledgerEntries[0]).toMatchObject({
      paymentId,
      type: 'HOLD',
    });
    expect(response.body.billerExchanges).toHaveLength(1);
    expect(response.body.billerExchanges[0]).toMatchObject({
      paymentId,
      attemptType: AttemptType.SEND,
      outcome: AttemptOutcome.CONFIRMED,
    });

    await request(app.getHttpServer())
      .get('/support/payments/UNKNOWN-REFERENCE')
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(404);
  });

  it('US-20: admin can search, and a customer gets 403', async () => {
    const adminToken = await loginAs('+2010000000503', UserRole.ADMIN);
    const customerToken = await loginAs('+2010000000504', UserRole.CUSTOMER);
    const { reference } = await seedPayment();

    await request(app.getHttpServer())
      .get(`/support/payments/${reference}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/support/payments/${reference}`)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(403);
  });

  it('US-25: audit rows are viewable and cannot be edited or deleted through the API', async () => {
    const supportToken = await loginAs('+2010000000505', UserRole.SUPPORT);
    await seedPayment();

    const list = await request(app.getHttpServer())
      .get('/support/audit-logs')
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(200);
    expect(list.body).toMatchObject({ page: 1, size: 10 });
    expect(Array.isArray(list.body.items)).toBe(true);
    expect(list.body.items.length).toBeGreaterThan(0);
    expect(list.body.total).toBeGreaterThanOrEqual(list.body.items.length);
    const row = list.body.items[0];

    await request(app.getHttpServer())
      .patch(`/support/audit-logs/${row.id}`)
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ reason: 'tampered' })
      .expect(404);
    await request(app.getHttpServer())
      .delete(`/support/audit-logs/${row.id}`)
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(404);
    await request(app.getHttpServer())
      .put(`/support/audit-logs/${row.id}`)
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ reason: 'tampered' })
      .expect(404);

    const after = await request(app.getHttpServer())
      .get('/support/audit-logs')
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(200);
    expect(after.body.items.find((item: { id: string }) => item.id === row.id)).toMatchObject({
      reason: row.reason,
    });
  });

  it('US-25: audit-log list is paged and capped', async () => {
    const supportToken = await loginAs('+2010000000506', UserRole.SUPPORT);
    await seedPayment();

    const first = await request(app.getHttpServer())
      .get('/support/audit-logs?page=1&size=2')
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(200);
    expect(first.body).toMatchObject({ page: 1, size: 2 });
    expect(first.body.items).toHaveLength(2);
    expect(first.body.total).toBeGreaterThan(2);

    const second = await request(app.getHttpServer())
      .get('/support/audit-logs?page=2&size=2')
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(200);
    expect(second.body).toMatchObject({ page: 2, size: 2 });
    expect(second.body.items).toHaveLength(2);
    expect(second.body.items[0].id).not.toBe(first.body.items[0].id);

    const capped = await request(app.getHttpServer())
      .get('/support/audit-logs?page=0&size=1000')
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(200);
    expect(capped.body).toMatchObject({ page: 1, size: 100 });
  });
});
