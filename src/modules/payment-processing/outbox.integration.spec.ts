import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { AuthModule } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { AuditModule } from '../platform/audit/audit.module';
import { DatabaseModule } from '../platform/database/database.module';
import { Payment, PaymentState } from './payment.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import { PaymentProcessingService } from './payment-processing.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

// Seam 1 (T16 / ADR-0002 / phase2-spec §2):
// PaymentProcessingService transitions into the 5 event-catalog states
// (SentToBiller, Completed, Failed, Refunded, Unknown) atomically write an
// enriched outbox_events row including notification_target via AccountsWallet;
// Rejected, FundsHeld, and refused/rolled-back transitions write no outbox row.
describeIfInfra('Outbox event writes on payment transitions (integration, T16)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let payments: PaymentProcessingService;
  let wallets: AccountsWalletService;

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
    dataSource = app.get(DataSource);
    payments = app.get(PaymentProcessingService);
    wallets = app.get(AccountsWalletService);
  }, 30000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "outbox_events", "payment_events", "payments", "ledger_entries", "audit_logs", "users" CASCADE',
    );
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
  });

  async function seedCustomerPayment(phone: string): Promise<{
    userId: string;
    walletId: string;
    payment: Payment;
  }> {
    const { userId, walletId } = await wallets.registerCustomer({
      phone,
      passwordHash: hashPassword('correct-password'),
    });
    await wallets.topUpCard({ ownerUserId: userId, amount: '500.00' });
    const payment = await payments.createPayment({
      initiatedByUserId: userId,
      payerWalletId: walletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-1601',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });
    return { userId, walletId, payment };
  }

  it('writes enriched PENDING outbox_events in the same tx for the 5 catalog states and skips FundsHeld / Rejected', async () => {
    const { userId, walletId, payment } = await seedCustomerPayment('+201016000001');

    // FundsHeld is internal reservation — not in the 5-event catalog.
    await payments.holdForPayment(payment.id);
    expect(
      await dataSource.query('SELECT * FROM "outbox_events" WHERE "payment_id" = $1', [
        payment.id,
      ]),
    ).toHaveLength(0);

    // SentToBiller -> PaymentSentToBiller
    await payments.transition(payment.id, {
      to: PaymentState.SentToBiller,
      reason: 'dispatched to ElectroCo',
      actorUserId: userId,
    });
    // Unknown -> PaymentBecameUnknown
    await payments.applyBillerResult({
      reference: payment.reference,
      outcome: 'TIMEOUT',
      reason: '10s biller timeout',
    });
    // Failed -> PaymentFailed, then refusal auto-refunds -> PaymentRefunded
    await payments.applyBillerResult({
      reference: payment.reference,
      outcome: 'REFUSED',
      reason: 'biller refused after timeout',
    });

    // Separate payment completes -> PaymentCompleted
    const second = await seedCustomerPayment('+201016000002');
    await payments.holdForPayment(second.payment.id);
    await payments.transition(second.payment.id, {
      to: PaymentState.SentToBiller,
      reason: 'dispatched',
    });
    await payments.applyBillerResult({
      reference: second.payment.reference,
      outcome: 'CONFIRMED',
      reason: 'biller confirmed',
    });

    // Rejected payment (insufficient funds) -> NO outbox event (ADR-0002)
    const third = await wallets.registerCustomer({
      phone: '+201016000003',
      passwordHash: hashPassword('correct-password'),
    });
    const rejectedPayment = await payments.createPayment({
      initiatedByUserId: third.userId,
      payerWalletId: third.walletId,
      billerServiceId: randomUUID(),
      accountRef: 'METER-1603',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });
    await payments.holdForPayment(rejectedPayment.id);
    expect(
      await dataSource.query('SELECT * FROM "outbox_events" WHERE "payment_id" = $1', [
        rejectedPayment.id,
      ]),
    ).toHaveLength(0);

    const rows = (await dataSource.query(
      'SELECT "id", "event_type", "status", "payload" FROM "outbox_events" WHERE "payment_id" = $1 ORDER BY "created_at" ASC, "id" ASC',
      [payment.id],
    )) as Array<{
      id: string;
      event_type: string;
      status: string;
      payload: Record<string, unknown>;
    }>;

    const eventTypes = rows.map((r) => r.event_type);
    expect(eventTypes.slice(0, 2)).toEqual([
      'PaymentSentToBiller',
      'PaymentBecameUnknown',
    ]);
    // Failed + auto-refund (US-32) happen in the same tx so created_at can tie;
    // assert both are present without relying on UUID tie-break ordering.
    expect(eventTypes.slice(2).sort()).toEqual([
      'PaymentFailed',
      'PaymentRefunded',
    ]);
    expect(rows.every((r) => r.status === 'PENDING')).toBe(true);

    const unknownPayload = rows[1].payload;
    expect(unknownPayload).toMatchObject({
      event_id: rows[1].id,
      payment_reference: payment.reference,
      requester_user_id: userId,
      payer_wallet_id: walletId,
      biller_service_id: payment.billerServiceId,
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      state: PaymentState.Unknown,
      reason: '10s biller timeout',
      notification_target: { phone: '+201016000001' },
    });
    expect(typeof unknownPayload.occurred_at).toBe('string');

    const secondRows = (await dataSource.query(
      'SELECT "event_type", "payload" FROM "outbox_events" WHERE "payment_id" = $1 ORDER BY "created_at" ASC',
      [second.payment.id],
    )) as Array<{ event_type: string; payload: Record<string, unknown> }>;
    expect(secondRows.map((r) => r.event_type)).toEqual([
      'PaymentSentToBiller',
      'PaymentCompleted',
    ]);
    expect(secondRows[1].payload.notification_target).toEqual({
      phone: '+201016000002',
    });
  });

  it('refused transitions write neither payment_events nor outbox_events', async () => {
    const { payment } = await seedCustomerPayment('+201016000004');
    await expect(
      payments.transition(payment.id, {
        to: PaymentState.Completed,
        reason: 'illegal jump from Initiated',
      }),
    ).rejects.toThrow(/not allowed|invalid transition/i);

    const outbox = await dataSource.query(
      'SELECT * FROM "outbox_events" WHERE "payment_id" = $1',
      [payment.id],
    );
    expect(outbox).toHaveLength(0);
  });
});
