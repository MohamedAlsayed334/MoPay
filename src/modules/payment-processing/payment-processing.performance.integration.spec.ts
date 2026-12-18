import { randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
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

// The load test is intentionally opt-in: it writes thousands of rows and must
// not run as part of the normal coverage job against the shared test database.
// CI runs it in its own job with RUN_PERF_TESTS=1.
const describeIfPerf =
  process.env.DATABASE_URL && process.env.RUN_PERF_TESTS === '1'
    ? describe
    : describe.skip;

const CONFIG_KEYS = [
  'daily_limit_basic',
  'daily_limit_verified',
  'daily_limit_agent',
  'min_amount',
  'max_amount',
  'velocity_max_attempts',
  'velocity_window_seconds',
  'velocity_block_seconds',
  'velocity_max_attempts_agent',
] as const;

type ConfigRow = { key: string; value: string; updated_by: string | null };

jest.setTimeout(600000);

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

describeIfPerf('Performance and NFR volume (integration, T24/NFR-1/NFR-2)', () => {
  let app: INestApplication;
  let payments: Repository<Payment>;
  let ledger: Repository<LedgerEntry>;
  let dataSource: DataSource;
  let wallets: AccountsWalletService;
  let paymentService: PaymentProcessingService;
  let jwt: JwtService;
  let mockBillers: RunningMockBillers;
  let baseUrl: string;
  let originalConfig: ConfigRow[] = [];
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
    // Listen explicitly. Supertest's implicit listen/close lifecycle for an
    // app.init() server strands requests when the next one is scheduled after
    // the server has gone idle and been closed between requests.
    await app.listen(0);
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    payments = app.get(getRepositoryToken(Payment));
    ledger = app.get(getRepositoryToken(LedgerEntry));
    dataSource = app.get(DataSource);
    wallets = app.get(AccountsWalletService);
    paymentService = app.get(PaymentProcessingService);
    jwt = app.get(JwtService);

    originalConfig = await dataSource.query(
      'SELECT "key", value, "updated_by" FROM "config_settings" WHERE "key" = ANY($1)',
      [[...CONFIG_KEYS]],
    );
  }, 120000);

  afterAll(async () => {
    try {
      if (dataSource?.isInitialized) {
        for (const row of originalConfig) {
          await dataSource.query(
            'UPDATE "config_settings" SET value = $1, "updated_by" = $2 WHERE "key" = $3',
            [row.value, row.updated_by, row.key],
          );
        }
        const restored = new Set(originalConfig.map((row) => row.key));
        for (const key of CONFIG_KEYS) {
          if (!restored.has(key)) {
            await dataSource.query('DELETE FROM "config_settings" WHERE "key" = $1', [key]);
          }
        }
      }
    } finally {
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
    }
  }, 120000);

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
  }, 120000);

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

  it('NFR-2: given mock billers, 100 payments/s for 60s with limit overrides keeps PayLink-side p95 under 300ms (biller delay excluded)', async () => {
    // NFR-2 allows either 1,200 accounts or limit overrides. We use overrides
    // (set in beforeEach), so a smaller pool keeps setup time out of the load run.
    const accountCount = 100;
    const durationSeconds = 60;
    const ratePerSecond = 100;
    const totalRequests = durationSeconds * ratePerSecond;

    const users: Array<{ token: string; userId: string }> = [];
    const setupStartedAt = Date.now();
    for (let i = 0; i < accountCount; i += 100) {
      const batch = Array.from({ length: Math.min(100, accountCount - i) }, (_, j) => createUser(i + j, '2015'));
      const registered = await Promise.all(batch);
      for (const u of registered) users.push({ token: u.token, userId: u.userId });
    }
    expect(users).toHaveLength(accountCount);
    console.log(`[NFR-2] setup=${((Date.now() - setupStartedAt) / 1000).toFixed(1)}s accounts=${accountCount}`);

    const latenciesMs: number[] = [];
    let failures = 0;
    const startedAt = Date.now();
    const intervalMs = 1000 / ratePerSecond;

    // Schedule one request every 10ms. Sending a burst of 100 at once queues
    // behind the DB pool and measures client-side wait time, not the 100 rps
    // target; a steady schedule keeps concurrency near the real load.
    // Drive the real listening server with fetch: Supertest manages its own
    // listen/close lifecycle and strands requests when the next one is
    // scheduled after an idle gap.
    const requests: Promise<void>[] = [];
    let sent = 0;
    const progress = setInterval(() => {
      console.log(
        `[NFR-2] progress elapsed=${((Date.now() - startedAt) / 1000).toFixed(1)}s sent=${sent}/${totalRequests} completed=${latenciesMs.length} failures=${failures}`,
      );
    }, 10000);
    for (let i = 0; i < totalRequests; i++) {
      const user = users[i % users.length];
      const body = JSON.stringify({
        billerServiceId: randomUUID(),
        accountRef: `PERF-${i}`,
        amount: '10.00',
        fee: '1.00',
      });
      const scheduledAt = startedAt + i * intervalMs;
      requests.push(
        new Promise<void>((resolve) => {
          setTimeout(() => {
            sent += 1;
            const t0 = process.hrtime.bigint();
            // Direct-pay path (no inquiry/biller call): measures PayLink-side
            // latency only. Mock billers are up but add no delay.
            void fetch(`${baseUrl}/payments`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${user.token}`,
                'idempotency-key': `perf-${i}`,
              },
              body,
            })
              .then(async (res) => {
                await res.arrayBuffer();
                latenciesMs.push(Number(process.hrtime.bigint() - t0) / 1_000_000);
                if (res.status !== 201) failures += 1;
              })
              .catch(() => {
                latenciesMs.push(Number(process.hrtime.bigint() - t0) / 1_000_000);
                failures += 1;
              })
              .finally(resolve);
          }, Math.max(0, scheduledAt - Date.now()));
        }),
      );
    }

    await Promise.all(requests);
    clearInterval(progress);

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
    expect(elapsedSeconds).toBeLessThan(90);
    expect(p95).toBeLessThan(300);
    expect(await payments.count()).toBe(totalRequests);
  }, 600000);

  it('NFR-1: 1,000 concurrent/duplicate requests across 50 wallets produce zero double charges and zero negative balances', async () => {
    const startedAt = Date.now();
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
    console.log(`[NFR-1] setup=${((Date.now() - startedAt) / 1000).toFixed(1)}s payments=${created.length}`);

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

    const holdStartedAt = Date.now();
    const outcomes = await mapWithConcurrency(holdRequests, 100, async (paymentId) => {
      try {
        const result = await paymentService.holdForPayment(paymentId);
        return { ok: true as const, state: result.state, reason: result.reason ?? null };
      } catch (err) {
        return { ok: false as const, error: (err as Error).message };
      }
    });
    console.log(`[NFR-1] holds=${((Date.now() - holdStartedAt) / 1000).toFixed(1)}s requests=${outcomes.length}`);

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

    // No negative balances across customer wallets/buckets. System wallets
    // (CARD_CLEARING) are expected to go negative as the counterparty of
    // simulated card top-ups, which are outside the hold flow under test.
    const balances = await dataSource.query(`
      SELECT l.wallet_id, l.bucket, SUM(l.amount)::numeric AS sum
      FROM ledger_entries l
      JOIN wallets w ON w.id = l.wallet_id
      WHERE w.system_code IS NULL
      GROUP BY l.wallet_id, l.bucket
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
  }, 600000);
});
