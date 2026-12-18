import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { LedgerEntry } from '../accounts-wallet/ledger-entry.entity';
import { AuthModule } from '../auth/auth.module';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { startMockBillers, type RunningMockBillers } from '../../testing/mock-billers';
import { Payment, PaymentState } from './payment.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import { PaymentProcessingService } from './payment-processing.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

describeIfInfra('Performance and NFR volume (integration, T24/NFR-1/NFR-2)', () => {
  let app: INestApplication;
  let payments: Repository<Payment>;
  let ledger: Repository<LedgerEntry>;
  let dataSource: DataSource;
  let wallets: AccountsWalletService;
  let paymentService: PaymentProcessingService;
  let jwt: JwtService;
  let mockBillers: RunningMockBillers;
  const previousElectrocoBaseUrl = process.env.ELECTROCO_BASE_URL;
  const previousAquacoBaseUrl = process.env.AQUACO_BASE_URL;
  const previousTopupnetBaseUrl = process.env.TOPUPNET_BASE_URL;

  beforeAll(async () => {
    mockBillers = await startMockBillers();
    process.env.ELECTROCO_BASE_URL = mockBillers.baseUrl;
    process.env.AQUACO_BASE_URL = mockBillers.baseUrl;
    process.env.TOPUPNET_BASE_URL = mockBillers.baseUrl;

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
    dataSource = app.get(DataSource);
    wallets = app.get(AccountsWalletService);
    paymentService = app.get(PaymentProcessingService);
    jwt = app.get(JwtService);
  });

  afterAll(async () => {
    if (previousElectrocoBaseUrl === undefined) {
      delete process.env.ELECTROCO_BASE_URL;
    } else {
      process.env.ELECTROCO_BASE_URL = previousElectrocoBaseUrl;
    }
    if (previousAquacoBaseUrl === undefined) {
      delete process.env.AQUACO_BASE_URL;
    } else {
      process.env.AQUACO_BASE_URL = previousAquacoBaseUrl;
    }
    if (previousTopupnetBaseUrl === undefined) {
      delete process.env.TOPUPNET_BASE_URL;
    } else {
      process.env.TOPUPNET_BASE_URL = previousTopupnetBaseUrl;
    }
    await app?.close();
    await mockBillers?.stop();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "account_blocks", "payment_attempts", "payment_events", "outbox_events", "payments", "inquiries", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
    // Config overrides keep the volume test focused on correctness/latency (NFR-1/NFR-2),
    // not on seeded fraud limits.
    await dataSource.query(`
      INSERT INTO "config_settings" ("key", "value", "updated_by") VALUES
        ('daily_limit_basic', '999999999', NULL),
        ('daily_limit_verified', '999999999', NULL),
        ('daily_limit_agent', '999999999', NULL),
        ('min_amount', '1', NULL),
        ('max_amount', '1000000', NULL),
        ('velocity_max_attempts', '0', NULL),
        ('velocity_window_seconds', '60', NULL),
        ('velocity_block_seconds', '600', NULL),
        ('velocity_max_attempts_agent', '0', NULL)
      ON CONFLICT ("key") DO UPDATE
        SET "value" = EXCLUDED."value", "updated_by" = NULL
    `);
  });

  async function createUser(index: number, phonePrefix = '2015'): Promise<{ token: string; userId: string; walletId: string }> {
    const phone = `+${phonePrefix}${String(10000000 + index).slice(-8)}`;
    // registerCustomer stores the hash as given; JWT path does not verify password.
    const { userId, walletId } = await wallets.registerCustomer({
      phone,
      passwordHash: 'test-hash-not-used-for-jwt-path',
    });
    const token = await jwt.signAsync({ sub: userId, role: 'CUSTOMER' });
    return { token, userId, walletId };
  }

  it('NFR-2: given mock billers, 100 payments/s for 60s over 1,200 accounts keeps PayLink-side p95 under 300ms (biller delay excluded)', async () => {
    const accountCount = 1200;
    const durationSeconds = 60;
    const ratePerSecond = 100;
    const totalRequests = durationSeconds * ratePerSecond;

    const users: Array<{ token: string; userId: string }> = [];
    // Create 1,200 accounts (setup). Direct service calls avoid bcrypt/HTTP overhead.
    for (let i = 0; i < accountCount; i += 100) {
      const batch = Array.from({ length: Math.min(100, accountCount - i) }, (_, j) => createUser(i + j, '2015'));
      const registered = await Promise.all(batch);
      for (const u of registered) users.push({ token: u.token, userId: u.userId });
    }
    expect(users).toHaveLength(accountCount);

    const latenciesMs: number[] = [];
    let failures = 0;
    const startedAt = Date.now();

    for (let second = 0; second < durationSeconds; second++) {
      const secondStart = Date.now();
      const batch = Array.from({ length: ratePerSecond }, (_, i) => {
        const globalIndex = second * ratePerSecond + i;
        const user = users[globalIndex % users.length];
        const body = {
          billerServiceId: randomUUID(),
          accountRef: `PERF-${globalIndex}`,
          amount: '10.00',
          fee: '1.00',
        };
        const t0 = process.hrtime.bigint();
        // Direct-pay path (no inquiry/biller call): measures PayLink-side latency only.
        return request(app.getHttpServer())
          .post('/payments')
          .set('Authorization', `Bearer ${user.token}`)
          .set('Idempotency-Key', `perf-${globalIndex}`)
          .send(body)
          .then((res) => {
            const dtMs = Number(process.hrtime.bigint() - t0) / 1_000_000;
            latenciesMs.push(dtMs);
            if (res.status !== 201) failures += 1;
          });
      });

      await Promise.all(batch);

      // Pace to sustain the target rate (100/s) over the full minute.
      const elapsed = Date.now() - secondStart;
      const sleepMs = 1000 - elapsed;
      if (sleepMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, sleepMs));
      }
    }

    const elapsedSeconds = (Date.now() - startedAt) / 1000;
    const p95 = percentile(latenciesMs, 95);
    const p99 = percentile(latenciesMs, 99);
    const avg = latenciesMs.reduce((a, b) => a + b, 0) / latenciesMs.length;

    console.log(
      `[NFR-2] requests=${latenciesMs.length}/${totalRequests} elapsed=${elapsedSeconds.toFixed(2)}s failures=${failures} avg=${avg.toFixed(2)}ms p95=${p95.toFixed(2)}ms p99=${p99.toFixed(2)}ms`,
    );

    expect(latenciesMs.length).toBe(totalRequests);
    expect(failures).toBe(0);
    expect(elapsedSeconds).toBeGreaterThanOrEqual(59);
    expect(p95).toBeLessThan(300);
    expect(await payments.count()).toBe(totalRequests);
  }, 300000);

  it('NFR-1: 1,000 concurrent/duplicate requests across 50 wallets produce zero double charges and zero negative balances', async () => {
    const walletCount = 50;
    const distinctPerWallet = 10; // 500 distinct payments
    const amount = '10.00';
    const fee = '1.00';
    const total = '11.00';

    const users: Array<{ userId: string; walletId: string }> = [];
    for (let i = 0; i < walletCount; i++) {
      const user = await createUser(i, '2016');
      // Fund enough for exactly 5 successful holds out of 10 distinct (55.00).
      await wallets.topUpCard({ ownerUserId: user.userId, amount: '55.00' });
      users.push({ userId: user.userId, walletId: user.walletId });
    }

    // Create 500 Initiated payments (10 per wallet). These are the targets for hold requests.
    const created: Payment[] = [];
    for (let w = 0; w < walletCount; w++) {
      for (let i = 0; i < distinctPerWallet; i++) {
        const payment = await paymentService.createPayment({
          initiatedByUserId: users[w].userId,
          payerWalletId: users[w].walletId,
          billerServiceId: randomUUID(),
          accountRef: `NFR1-${w}-${i}`,
          amount,
          fee,
          total,
        });
        created.push(payment);
      }
    }
    expect(created).toHaveLength(500);

    // 1,000 concurrent/duplicate hold requests across the 50 wallets:
    // each distinct payment is targeted twice (duplicate/concurrent attempt).
    const holdRequests: string[] = [];
    for (const p of created) {
      holdRequests.push(p.id);
      holdRequests.push(p.id);
    }
    expect(holdRequests).toHaveLength(1000);

    // Shuffle to interleave wallets and duplicates.
    for (let i = holdRequests.length - 1; i > 0; i--) {
      const j = (i * 13 + 7) % (i + 1);
      [holdRequests[i], holdRequests[j]] = [holdRequests[j], holdRequests[i]];
    }

    const outcomes = await mapWithConcurrency(holdRequests, 100, async (paymentId) => {
      try {
        const result = await paymentService.holdForPayment(paymentId);
        return { ok: true as const, state: result.state, reason: result.reason ?? null };
      } catch (err) {
        return { ok: false as const, error: (err as Error).message };
      }
    });

    // Every attempt either held, was rejected for insufficient funds, or was a duplicate-hold
    // attempt on an already-held payment. No unexpected errors.
    for (const outcome of outcomes) {
      if (!outcome.ok) {
        expect(outcome.error).toMatch(/only an Initiated payment|not allowed|already/i);
      } else {
        expect([PaymentState.FundsHeld, PaymentState.Rejected]).toContain(outcome.state);
        if (outcome.state === PaymentState.Rejected) {
          expect(outcome.reason).toBe('INSUFFICIENT_FUNDS');
        }
      }
    }

    // No double charges: at most one HOLD ledger pair per payment.
    const holdCounts = await dataSource.query(
      `SELECT payment_id, COUNT(*)::int AS c FROM ledger_entries WHERE type = 'HOLD' GROUP BY payment_id`,
    );
    for (const row of holdCounts) {
      expect(Number(row.c)).toBe(2); // one debit + one credit per hold
    }

    // Exactly 500 payments total, each resolved; no extra payment rows.
    expect(await payments.count()).toBe(500);
    const states = await dataSource.query(
      `SELECT state, COUNT(*)::int AS c FROM payments GROUP BY state ORDER BY state`,
    );
    const stateMap = new Map(states.map((r: { state: string; c: number }) => [r.state, Number(r.c)]));
    // Each wallet had funds for 5 of 10: 50*5 held, 50*5 rejected.
    expect(stateMap.get(PaymentState.FundsHeld)).toBe(250);
    expect(stateMap.get(PaymentState.Rejected)).toBe(250);

    // No negative balances across all wallets/buckets.
    const balances = await dataSource.query(`
      SELECT wallet_id, bucket, SUM(amount)::numeric AS sum
      FROM ledger_entries
      GROUP BY wallet_id, bucket
    `);
    for (const row of balances) {
      expect(Number(row.sum)).toBeGreaterThanOrEqual(0);
    }

    // Per-wallet invariants: no negative, funds conserved, held == 5*11.00.
    for (const user of users) {
      const balance = await wallets.getBalance(user.walletId);
      const available = Number(balance.available);
      const held = Number(balance.held);
      expect(available).toBeGreaterThanOrEqual(0);
      expect(held).toBeGreaterThanOrEqual(0);
      expect(available + held).toBeCloseTo(55, 2);
      expect(held).toBeCloseTo(55, 2); // 5 held * 11.00
      expect(available).toBeCloseTo(0, 2);

      const walletLedger = await ledger.find({ where: { walletId: user.walletId } });
      const sum = walletLedger.reduce((acc, e) => acc + Number(e.amount), 0);
      expect(sum).toBeCloseTo(55, 2);
    }
  }, 180000);
});
