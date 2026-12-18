import { randomUUID } from 'node:crypto';
import { INestApplicationContext } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { DatabaseModule } from '../platform/database/database.module';
import { OutboxEventPayload } from '../payment-processing/outbox-event.entity';
import { PaymentState } from '../payment-processing/payment.entity';
import { StreamMessage } from '../platform/redis/event-stream.port';
import { NotificationChannel, NotificationStatus } from './notification.entity';
import { NOTIFICATION_SENDER, NotificationSender, NotificationSendRequest } from './notification-sender.port';
import { NotificationsConsumerService } from './notifications-consumer.service';
import { NotificationsModule } from './notifications.module';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

class FakeSender implements NotificationSender {
  public readonly sent: NotificationSendRequest[] = [];
  public failChannels = new Set<NotificationChannel>();
  public onSend: (() => Promise<void>) | null = null;

  async send(request: NotificationSendRequest): Promise<void> {
    if (this.failChannels.has(request.channel)) {
      throw new Error(`${request.channel} provider down`);
    }
    if (this.onSend) await this.onSend();
    this.sent.push(request);
  }
}

describeIfDb('Notifications consumer (integration, T17)', () => {
  let app: INestApplicationContext;
  let dataSource: DataSource;
  let consumer: NotificationsConsumerService;
  let sender: FakeSender;

  beforeAll(async () => {
    sender = new FakeSender();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), DatabaseModule, NotificationsModule],
    })
      .overrideProvider(NOTIFICATION_SENDER)
      .useValue(sender)
      .compile();

    app = moduleFixture;
    await app.init();
    dataSource = app.get(DataSource);
    consumer = app.get(NotificationsConsumerService);
  }, 30000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    sender.sent.length = 0;
    sender.failChannels.clear();
    sender.onSend = null;
    await dataSource.query('TRUNCATE "notifications", "notification_inbox" CASCADE');
  });

  function makeMessage(overrides: Partial<OutboxEventPayload> = {}): StreamMessage {
    const payload: OutboxEventPayload = {
      event_id: randomUUID(),
      occurred_at: new Date().toISOString(),
      payment_reference: 'PAY-001',
      requester_user_id: randomUUID(),
      payer_wallet_id: randomUUID(),
      biller_service_id: randomUUID(),
      amount: '150.00',
      fee: '2.50',
      total: '152.50',
      state: PaymentState.Completed,
      reason: null,
      notification_target: { phone: '+201000000001' },
      ...overrides,
    };
    return { id: '1-0', eventType: 'PaymentCompleted', payload: payload as unknown as Record<string, unknown> };
  }

  it('sends SMS and push for Completed with reference and amount (US-22)', async () => {
    const message = makeMessage();
    const claimed = await consumer.handleEvent(message);
    expect(claimed).toBe(true);

    expect(sender.sent).toHaveLength(2);
    expect(sender.sent.map((s) => s.channel).sort()).toEqual(['PUSH', 'SMS']);
    for (const s of sender.sent) {
      expect(s.target).toBe('+201000000001');
      expect(s.message).toContain('PAY-001');
      expect(s.message).toContain('150.00');
    }

    const rows = (await dataSource.query(
      'SELECT channel, status, attempt_count FROM "notifications" ORDER BY channel ASC',
    )) as Array<{ channel: string; status: string; attempt_count: number }>;
    expect(rows).toEqual([
      { channel: 'PUSH', status: NotificationStatus.SENT, attempt_count: 1 },
      { channel: 'SMS', status: NotificationStatus.SENT, attempt_count: 1 },
    ]);
  });

  it('sends clear reason for Failed and Refunded (US-22/US-32)', async () => {
    await consumer.handleEvent(
      makeMessage({ event_id: randomUUID(), state: PaymentState.Failed, reason: 'biller refused' }),
    );
    await consumer.handleEvent(
      makeMessage({ event_id: randomUUID(), state: PaymentState.Refunded, reason: 'biller refused; hold released' }),
    );

    const messages = sender.sent.map((s) => s.message);
    expect(messages.some((m) => m.includes('failed') && m.includes('biller refused'))).toBe(true);
    expect(messages.some((m) => m.includes('refunded') && m.includes('biller refused; hold released'))).toBe(true);
  });

  it('tells customer payment is being processed when Unknown (US-22/HC2)', async () => {
    await consumer.handleEvent(makeMessage({ event_id: randomUUID(), state: PaymentState.Unknown, reason: null }));
    expect(sender.sent).toHaveLength(2);
    expect(sender.sent.every((s) => s.message.toLowerCase().includes('being processed'))).toBe(true);
  });

  it('retries SMS 3 times then marks UNDELIVERED while push still sends (US-23/HC5)', async () => {
    sender.failChannels.add(NotificationChannel.SMS);
    const message = makeMessage({ event_id: randomUUID(), state: PaymentState.Completed });

    await expect(consumer.handleEvent(message)).resolves.toBe(true);

    const rows = (await dataSource.query(
      'SELECT channel, status, attempt_count, last_error FROM "notifications" ORDER BY channel ASC',
    )) as Array<{ channel: string; status: string; attempt_count: number; last_error: string | null }>;
    expect(rows).toEqual([
      {
        channel: 'PUSH',
        status: NotificationStatus.SENT,
        attempt_count: 1,
        last_error: null,
      },
      {
        channel: 'SMS',
        status: NotificationStatus.UNDELIVERED,
        attempt_count: 3,
        last_error: 'SMS provider down',
      },
    ]);
    // payment-side effects are outside this worker module; only notifications are recorded.
    expect(sender.sent.filter((s) => s.channel === NotificationChannel.PUSH)).toHaveLength(1);
  });

  it('records UNDELIVERED rows when notification_target is missing instead of dropping silently', async () => {
    const message = makeMessage({
      event_id: randomUUID(),
      notification_target: null,
    });
    await expect(consumer.handleEvent(message)).resolves.toBe(true);

    expect(sender.sent).toHaveLength(0);
    const rows = (await dataSource.query(
      'SELECT channel, status, attempt_count, last_error FROM "notifications" ORDER BY channel ASC',
    )) as Array<{ channel: string; status: string; attempt_count: number; last_error: string | null }>;
    expect(rows).toEqual([
      {
        channel: 'PUSH',
        status: NotificationStatus.UNDELIVERED,
        attempt_count: 0,
        last_error: 'missing notification_target',
      },
      {
        channel: 'SMS',
        status: NotificationStatus.UNDELIVERED,
        attempt_count: 0,
        last_error: 'missing notification_target',
      },
    ]);
  });

  it('persists the attempt as PENDING before calling the external sender', async () => {
    const seen: Array<{ status: string; attempt_count: number }> = [];
    sender.onSend = async () => {
      if (seen.length > 0) return;
      const rows = (await dataSource.query(
        'SELECT status, attempt_count FROM "notifications" WHERE channel = $1',
        [NotificationChannel.SMS],
      )) as Array<{ status: string; attempt_count: number }>;
      seen.push(...rows);
    };

    await consumer.handleEvent(makeMessage());

    expect(seen).toHaveLength(1);
    expect(seen[0].status).toBe(NotificationStatus.PENDING);
    expect(seen[0].attempt_count).toBeGreaterThanOrEqual(1);
  });

  it('dedupes same event_id redelivery (inbox)', async () => {
    const message = makeMessage({ event_id: randomUUID() });
    await consumer.handleEvent(message);
    await consumer.handleEvent({ ...message, id: '2-0' });

    const inboxRows = await dataSource.query('SELECT event_id FROM "notification_inbox"');
    const notifRows = await dataSource.query('SELECT event_id FROM "notifications"');
    expect(inboxRows).toHaveLength(1);
    expect(notifRows).toHaveLength(2); // sms + push
    expect(sender.sent).toHaveLength(2);
  });
});
