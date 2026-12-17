import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { LedgerEntry } from '../accounts-wallet/ledger-entry.entity';
import { AuthModule } from '../auth/auth.module';
import { AuditLog } from '../platform/audit/audit-log.entity';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { Payment, PaymentState } from './payment.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import { PaymentProcessingService } from './payment-processing.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

// Seam under test (issue #17, D-14, US-10/HC1):
// POST /payments with Idempotency-Key header behind JwtAuthGuard.
// Enforces UNIQUE(initiated_by_user_id, idempotency_key), stores the
// request hash, replays the stored result (including Rejected), and
// rejects same-key/different-body reuse with 409 IDEMPOTENCY_KEY_REUSED.
describeIfInfra('Idempotent pay requests (integration, US-10/HC1)', () => {
  let app: INestApplication;
  let payments: Repository<Payment>;
  let ledger: Repository<LedgerEntry>;
  let audits: Repository<AuditLog>;
  let dataSource: DataSource;
  let service: PaymentProcessingService;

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
    ledger = app.get(getRepositoryToken(LedgerEntry));
    audits = app.get(getRepositoryToken(AuditLog));
    dataSource = app.get(DataSource);
    service = app.get(PaymentProcessingService);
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

  async function registerUser(): Promise<{ token: string; userId: string; walletId: string }> {
    const digits = String(Math.floor(10000000 + Math.random() * 89999999));
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ phone: `+2010${digits}`, password: 'correct-password' })
      .expect(201);
    return {
      token: response.body.accessToken as string,
      userId: response.body.userId as string,
      walletId: response.body.walletId as string,
    };
  }

  function payRequest(
    token: string,
    key: string | undefined,
    body: Record<string, unknown>,
  ): request.Test {
    const req = request(app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${token}`);
    if (key !== undefined) {
      req.set('Idempotency-Key', key);
    }
    return req.send(body);
  }

  function paymentBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      billerServiceId: randomUUID(),
      accountRef: 'METER-001',
      amount: '350.00',
      fee: '2.50',
      ...overrides,
    };
  }

  it('US-10/HC1: same requester and key with the same body returns the original result, with no new payment or ledger entry', async () => {
    const user = await registerUser();
    const key = 'key-replay-001';
    const body = paymentBody();

    const first = await payRequest(user.token, key, body).expect(201);
    expect(first.body).toMatchObject({
      state: PaymentState.Initiated,
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      accountRef: 'METER-001',
    });
    expect(typeof first.body.reference).toBe('string');

    const second = await payRequest(user.token, key, body).expect(201);

    expect(second.body.id).toBe(first.body.id);
    expect(second.body.reference).toBe(first.body.reference);
    expect(second.body.state).toBe(PaymentState.Initiated);
    expect(await payments.count()).toBe(1);
    expect(await ledger.count()).toBe(0);
    expect(await audits.count({ where: { action: 'PAYMENT_CREATED' } })).toBe(1);
  });

  it('US-10/D-14: same key with a different amount or bill is rejected with 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const user = await registerUser();
    const key = 'key-reuse-001';
    const body = paymentBody();

    await payRequest(user.token, key, body).expect(201);

    const differentAmount = await payRequest(user.token, key, {
      ...body,
      amount: '400.00',
    }).expect(409);
    expect(differentAmount.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const differentAccount = await payRequest(user.token, key, {
      ...body,
      accountRef: 'METER-999',
    }).expect(409);
    expect(differentAccount.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const differentBiller = await payRequest(user.token, key, {
      ...body,
      billerServiceId: randomUUID(),
    }).expect(409);
    expect(differentBiller.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    expect(await payments.count()).toBe(1);
  });

  it('US-10: a stored Rejected result replays as Rejected, and a new key is needed to retry', async () => {
    const user = await registerUser();
    const key = 'key-rejected-001';
    const body = paymentBody();

    const first = await payRequest(user.token, key, body).expect(201);
    await service.transition(first.body.id as string, {
      to: PaymentState.Rejected,
      reason: 'INSUFFICIENT_FUNDS',
    });

    const replay = await payRequest(user.token, key, body).expect(201);
    expect(replay.body.id).toBe(first.body.id);
    expect(replay.body.state).toBe(PaymentState.Rejected);
    expect(replay.body.reason).toBe('INSUFFICIENT_FUNDS');
    expect(await payments.count()).toBe(1);

    const retry = await payRequest(user.token, 'key-rejected-002', body).expect(201);
    expect(retry.body.id).not.toBe(first.body.id);
    expect(retry.body.state).toBe(PaymentState.Initiated);
    expect(await payments.count()).toBe(2);
  });

  it('US-10: two different users can use the same key and get two separate payments', async () => {
    const alice = await registerUser();
    const bob = await registerUser();
    const key = 'shared-key-001';
    const body = paymentBody();

    const first = await payRequest(alice.token, key, body).expect(201);
    const second = await payRequest(bob.token, key, body).expect(201);

    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.reference).not.toBe(first.body.reference);
    expect(await payments.count()).toBe(2);

    const stored = await payments.find({ order: { createdAt: 'ASC' } });
    const byUser = new Map(stored.map((p) => [p.initiatedByUserId, p]));
    expect(byUser.get(alice.userId)?.payerWalletId).toBe(alice.walletId);
    expect(byUser.get(bob.userId)?.payerWalletId).toBe(bob.walletId);
  });

  it('US-10/D-14: a missing key or invalid body is 400 and does not consume the key', async () => {
    const user = await registerUser();
    const key = 'key-validation-001';

    await payRequest(user.token, undefined, paymentBody()).expect(400);
    await payRequest(user.token, key, paymentBody({ amount: '0' })).expect(400);
    expect(await payments.count()).toBe(0);

    await payRequest(user.token, key, paymentBody()).expect(201);
    expect(await payments.count()).toBe(1);
  });

  it('US-10/D-14: concurrent identical requests with the same key create one payment and both return it', async () => {
    const user = await registerUser();
    const key = 'key-race-001';
    const body = paymentBody();

    const [first, second] = await Promise.all([
      payRequest(user.token, key, body),
      payRequest(user.token, key, body),
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.reference).toBe(second.body.reference);
    expect(await payments.count()).toBe(1);
    expect(await ledger.count()).toBe(0);
  });
});
