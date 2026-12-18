import { randomUUID } from 'node:crypto';
import { INestApplicationContext } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AccountsWalletModule } from '../modules/accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../modules/accounts-wallet/accounts-wallet.service';
import { AuthModule } from '../modules/auth/auth.module';
import { OutboxPublisherService } from '../modules/payment-processing/outbox-publisher.service';
import { PaymentState } from '../modules/payment-processing/payment.entity';
import { PaymentProcessingModule } from '../modules/payment-processing/payment-processing.module';
import { PaymentProcessingService } from '../modules/payment-processing/payment-processing.service';
import { AuditModule } from '../modules/platform/audit/audit.module';
import { DatabaseModule } from '../modules/platform/database/database.module';
import {
  EVENT_STREAM_PORT,
  EventStreamPort,
  PAYLINK_EVENTS_STREAM,
  StreamMessage,
} from '../modules/platform/redis/event-stream.port';
import { StreamWorkerService } from './stream-worker.service';
import { WorkerModule } from './worker.module';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
const describeIfFullInfra =
  process.env.DATABASE_URL && process.env.REDIS_URL ? describe : describe.skip;

class InMemoryWorkerStreamStub implements EventStreamPort {
  public readonly groups = new Set<string>();
  public readonly queues = new Map<string, StreamMessage[]>();
  public readonly acked = new Map<string, string[]>();

  async publish(
    _stream: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<string> {
    const id = `${Date.now()}-${Math.random()}`;
    const msg: StreamMessage = { id, eventType, payload };
    for (const group of this.groups) {
      const list = this.queues.get(group) ?? [];
      list.push(msg);
      this.queues.set(group, list);
    }
    return id;
  }

  async ensureConsumerGroup(_stream: string, group: string): Promise<void> {
    this.groups.add(group);
    if (!this.queues.has(group)) {
      this.queues.set(group, []);
    }
  }

  async readGroup(
    _stream: string,
    group: string,
    _consumer: string,
    count: number,
  ): Promise<StreamMessage[]> {
    const queue = this.queues.get(group) ?? [];
    return queue.splice(0, count);
  }

  async ack(_stream: string, group: string, messageIds: string[]): Promise<void> {
    const list = this.acked.get(group) ?? [];
    list.push(...messageIds);
    this.acked.set(group, list);
  }
}

// Seam 3 (T16 / ADR-0001 / ADR-0002 / ADR-0003):
// Worker runtime boots WorkerModule (no HTTP server, no PaymentProcessing),
// ensures consumer groups for notifications and reconciliation, records
// event_id in each module's inbox table, deduplicates redeliveries, and acks.
describeIfDb('Worker runtime + idempotent inbox skeleton (integration, T16)', () => {
  let app: INestApplicationContext;
  let dataSource: DataSource;
  let worker: StreamWorkerService;
  let streamStub: InMemoryWorkerStreamStub;

  beforeAll(async () => {
    streamStub = new InMemoryWorkerStreamStub();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideProvider(EVENT_STREAM_PORT)
      .useValue(streamStub)
      .compile();

    app = moduleFixture;
    await app.init();
    dataSource = app.get(DataSource);
    worker = app.get(StreamWorkerService);
  }, 30000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    streamStub.groups.clear();
    streamStub.queues.clear();
    streamStub.acked.clear();
    await dataSource.query(
      'TRUNCATE "notification_inbox", "reconciliation_inbox" CASCADE',
    );
  });

  it('consumes events into notification_inbox and reconciliation_inbox, ignores duplicate event_id, and acks both', async () => {
    const eventId = randomUUID();
    const payload = {
      event_id: eventId,
      occurred_at: new Date().toISOString(),
      payment_reference: 'PAY-T16-DUP',
      state: PaymentState.Completed,
    };

    await streamStub.ensureConsumerGroup(PAYLINK_EVENTS_STREAM, 'notifications');
    await streamStub.ensureConsumerGroup(PAYLINK_EVENTS_STREAM, 'reconciliation');

    // Deliver the same event_id twice (at-least-once simulation).
    const firstId = await streamStub.publish(
      PAYLINK_EVENTS_STREAM,
      'PaymentCompleted',
      payload,
    );
    const secondId = await streamStub.publish(
      PAYLINK_EVENTS_STREAM,
      'PaymentCompleted',
      payload,
    );

    const result = await worker.pollOnce(10);
    expect(result.notifications).toEqual({ read: 2, processed: 1, deduplicated: 1 });
    expect(result.reconciliation).toEqual({ read: 2, processed: 1, deduplicated: 1 });

    expect(streamStub.acked.get('notifications')).toEqual([firstId, secondId]);
    expect(streamStub.acked.get('reconciliation')).toEqual([firstId, secondId]);

    const notifRows = await dataSource.query(
      'SELECT "event_id", "event_type" FROM "notification_inbox" WHERE "event_id" = $1',
      [eventId],
    );
    const reconRows = await dataSource.query(
      'SELECT "event_id", "event_type" FROM "reconciliation_inbox" WHERE "event_id" = $1',
      [eventId],
    );
    expect(notifRows).toHaveLength(1);
    expect(reconRows).toHaveLength(1);

    // Worker runtime isolation (ADR-0001 / ADR-0003): no payment or wallet modules.
    expect(() => app.get(PaymentProcessingService)).toThrow();
    expect(() => app.get(AccountsWalletService)).toThrow();
  });
});

// Seam 4 (T16 CI live Redis + Postgres round-trip):
// Real PaymentProcessing -> OutboxPublisherService -> Redis XADD paylink.events
// -> StreamWorkerService XREADGROUP -> notification_inbox & reconciliation_inbox -> XACK.
describeIfFullInfra('Outbox to Redis Streams to Worker end-to-end (CI)', () => {
  let monolith: TestingModule;
  let workerApp: TestingModule;
  let dataSource: DataSource;
  let payments: PaymentProcessingService;
  let wallets: AccountsWalletService;
  let publisher: OutboxPublisherService;
  let worker: StreamWorkerService;

  beforeAll(async () => {
    monolith = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        AccountsWalletModule,
        PaymentProcessingModule,
      ],
    }).compile();
    await monolith.init();

    workerApp = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await workerApp.init();

    dataSource = monolith.get(DataSource);
    payments = monolith.get(PaymentProcessingService);
    wallets = monolith.get(AccountsWalletService);
    publisher = monolith.get(OutboxPublisherService);
    worker = workerApp.get(StreamWorkerService);
  }, 30000);

  afterAll(async () => {
    await workerApp?.close();
    await monolith?.close();
  });

  it('publishes outbox row to real Redis paylink.events and delivers it to both worker consumer groups', async () => {
    await dataSource.query(
      'TRUNCATE "notification_inbox", "reconciliation_inbox", "outbox_events", "payment_events", "payments", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');

    // Ensure groups exist before publishing so the stream captures the message from 0/>.
    await worker.ensureGroups();

    const { userId, walletId } = await wallets.registerCustomer({
      phone: '+201016000099',
      passwordHash: 'hash',
    });
    const payment = await payments.createPayment({
      initiatedByUserId: userId,
      payerWalletId: walletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-REDIS',
      amount: '150.00',
      fee: '2.50',
      total: '152.50',
    });
    await payments.transition(payment.id, { to: PaymentState.FundsHeld });
    await payments.transition(payment.id, { to: PaymentState.SentToBiller });

    const pubResult = await publisher.publishPendingBatch(10);
    expect(pubResult.published).toBe(1);

    const pollResult = await worker.pollOnce(10);
    expect(pollResult.notifications.processed).toBeGreaterThanOrEqual(1);
    expect(pollResult.reconciliation.processed).toBeGreaterThanOrEqual(1);

    const outboxRows = (await dataSource.query(
      'SELECT "id", "status" FROM "outbox_events" WHERE "payment_id" = $1',
      [payment.id],
    )) as Array<{ id: string; status: string }>;
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0].status).toBe('PUBLISHED');

    const notif = await dataSource.query(
      'SELECT "event_id" FROM "notification_inbox" WHERE "event_id" = $1',
      [outboxRows[0].id],
    );
    const recon = await dataSource.query(
      'SELECT "event_id" FROM "reconciliation_inbox" WHERE "event_id" = $1',
      [outboxRows[0].id],
    );
    expect(notif).toHaveLength(1);
    expect(recon).toHaveLength(1);
  });
});
