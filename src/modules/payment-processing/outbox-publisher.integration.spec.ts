import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { AuthModule } from '../auth/auth.module';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import {
  EVENT_STREAM_PORT,
  EventStreamPort,
  PAYLINK_EVENTS_STREAM,
  StreamMessage,
} from '../platform/redis/event-stream.port';
import { OutboxPublisherService } from './outbox-publisher.service';
import { PaymentState } from './payment.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import { PaymentProcessingService } from './payment-processing.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

class InMemoryEventStreamStub implements EventStreamPort {
  public available = true;
  public readonly published: Array<{
    stream: string;
    eventType: string;
    payload: Record<string, unknown>;
  }> = [];

  async publish(
    stream: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<string> {
    if (!this.available) {
      throw new Error('ECONNREFUSED redis:6379');
    }
    this.published.push({ stream, eventType, payload });
    return `${Date.now()}-${this.published.length}`;
  }

  async ensureConsumerGroup(): Promise<void> {}
  async readGroup(): Promise<StreamMessage[]> {
    return [];
  }
  async ack(): Promise<void> {}
}

// Seam 2 (T16 / ADR-0001 / ADR-0002):
// OutboxPublisherService claims PENDING outbox_events via FOR UPDATE SKIP LOCKED,
// publishes to paylink.events via EventStreamPort, and marks them PUBLISHED.
// During broker outage, payments still commit and outbox rows accumulate as
// PENDING until Redis recovers.
describeIfInfra('Outbox publisher + broker outage tolerance (integration, T16)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let payments: PaymentProcessingService;
  let wallets: AccountsWalletService;
  let publisher: OutboxPublisherService;
  let streamStub: InMemoryEventStreamStub;

  beforeAll(async () => {
    streamStub = new InMemoryEventStreamStub();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        AccountsWalletModule,
        PaymentProcessingModule,
      ],
    })
      .overrideProvider(EVENT_STREAM_PORT)
      .useValue(streamStub)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get(DataSource);
    payments = app.get(PaymentProcessingService);
    wallets = app.get(AccountsWalletService);
    publisher = app.get(OutboxPublisherService);
  }, 30000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    streamStub.available = true;
    streamStub.published.length = 0;
    await dataSource.query(
      'TRUNCATE "outbox_events", "payment_events", "payments", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
  });

  it('publishes PENDING outbox rows to paylink.events and marks them PUBLISHED without double-publishing concurrently', async () => {
    const { userId, walletId } = await wallets.registerCustomer({
      phone: '+201016000010',
      passwordHash: 'hash',
    });
    const payment = await payments.createPayment({
      initiatedByUserId: userId,
      payerWalletId: walletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-1610',
      amount: '100.00',
      fee: '2.50',
      total: '102.50',
    });
    await payments.transition(payment.id, { to: PaymentState.FundsHeld });
    await payments.transition(payment.id, { to: PaymentState.SentToBiller });
    await payments.applyBillerResult({
      reference: payment.reference,
      outcome: 'CONFIRMED',
      reason: 'ok',
    });

    const [r1, r2] = await Promise.all([
      publisher.publishPendingBatch(10),
      publisher.publishPendingBatch(10),
    ]);

    expect(r1.published + r2.published).toBe(2);
    expect(streamStub.published).toHaveLength(2);
    expect(streamStub.published.map((m) => m.stream)).toEqual([
      PAYLINK_EVENTS_STREAM,
      PAYLINK_EVENTS_STREAM,
    ]);
    expect(streamStub.published.map((m) => m.eventType)).toEqual([
      'PaymentSentToBiller',
      'PaymentCompleted',
    ]);

    const rows = (await dataSource.query(
      'SELECT "status", "published_at" FROM "outbox_events" WHERE "payment_id" = $1',
      [payment.id],
    )) as Array<{ status: string; published_at: Date | null }>;
    expect(rows.every((r) => r.status === 'PUBLISHED' && r.published_at !== null)).toBe(
      true,
    );
  });

  it('ADR-0001: when Redis is unavailable, payments still commit and PENDING outbox rows accumulate until recovery', async () => {
    streamStub.available = false;

    const { userId, walletId } = await wallets.registerCustomer({
      phone: '+201016000011',
      passwordHash: 'hash',
    });
    const payment = await payments.createPayment({
      initiatedByUserId: userId,
      payerWalletId: walletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-1611',
      amount: '200.00',
      fee: '2.50',
      total: '202.50',
    });
    await payments.transition(payment.id, { to: PaymentState.FundsHeld });
    await payments.transition(payment.id, { to: PaymentState.SentToBiller });
    const completed = await payments.applyBillerResult({
      reference: payment.reference,
      outcome: 'CONFIRMED',
      reason: 'confirmed during broker outage',
    });
    expect(completed.payment.state).toBe(PaymentState.Completed);

    const failedBatch = await publisher.publishPendingBatch(10);
    expect(failedBatch.published).toBe(0);
    expect(failedBatch.failed).toBe(2);
    expect(streamStub.published).toHaveLength(0);

    const pendingRows = (await dataSource.query(
      'SELECT "status", "attempts", "last_error" FROM "outbox_events" WHERE "payment_id" = $1',
      [payment.id],
    )) as Array<{ status: string; attempts: number; last_error: string | null }>;
    expect(pendingRows).toHaveLength(2);
    expect(
      pendingRows.every(
        (r) =>
          r.status === 'PENDING' &&
          r.attempts === 1 &&
          (r.last_error ?? '').includes('ECONNREFUSED'),
      ),
    ).toBe(true);

    // Broker recovers -> accumulated rows publish cleanly.
    streamStub.available = true;
    const recoveredBatch = await publisher.publishPendingBatch(10);
    expect(recoveredBatch.published).toBe(2);
    expect(recoveredBatch.failed).toBe(0);
    expect(streamStub.published).toHaveLength(2);
  });
});
