import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { AuditModule } from '../platform/audit/audit.module';
import { AuditLog } from '../platform/audit/audit-log.entity';
import { DatabaseModule } from '../platform/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { UserRole } from '../auth/user-role.enum';
import { Payment, PaymentState } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { PaymentProcessingModule } from './payment-processing.module';
import { PaymentProcessingService } from './payment-processing.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

// Seams under test (agreed in issue #16 / phase2-spec §2-3):
// - PaymentProcessingService.transition: enforces the 9 allowed transitions
//   from docs/design/05-state-payment.puml, writes PaymentEvent + audit.
// - PaymentProcessingService.applyBillerResult: single idempotent entry point.
// - GET /payments/:reference behind JwtAuthGuard (US-30).
describeIfInfra('Payment state machine + ApplyBillerResult (integration)', () => {
  let app: INestApplication;
  let service: PaymentProcessingService;
  let payments: Repository<Payment>;
  let events: Repository<PaymentEvent>;
  let audits: Repository<AuditLog>;
  let dataSource: DataSource;
  let jwt: JwtService;

  const ownerId = randomUUID();
  const otherId = randomUUID();
  const walletId = randomUUID();
  const billerServiceId = randomUUID();

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        PaymentProcessingModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    service = app.get(PaymentProcessingService);
    payments = app.get(getRepositoryToken(Payment));
    events = app.get(getRepositoryToken(PaymentEvent));
    audits = app.get(getRepositoryToken(AuditLog));
    dataSource = app.get(DataSource);
    jwt = app.get(JwtService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE "payment_events", "payments", "audit_logs" CASCADE');
  });

  function tokenFor(userId: string): string {
    return jwt.sign({ sub: userId, phone: '+201000000099', role: UserRole.CUSTOMER });
  }

  async function createPayment(overrides: { initiatedByUserId?: string } = {}): Promise<Payment> {
    return service.createPayment({
      initiatedByUserId: overrides.initiatedByUserId ?? ownerId,
      payerWalletId: walletId,
      billerServiceId,
      accountRef: 'METER-001',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
    });
  }

  async function createPaymentAt(state: PaymentState): Promise<Payment> {
    const payment = await createPayment();
    await payments.update({ id: payment.id }, { state });
    return payments.findOneByOrFail({ id: payment.id });
  }

  it('US-11: terminal states refuse every transition and do not change', async () => {
    for (const terminal of [PaymentState.Completed, PaymentState.Rejected, PaymentState.Refunded]) {
      const payment = await createPaymentAt(terminal);
      for (const to of Object.values(PaymentState)) {
        await expect(
          service.transition(payment.id, { to, reason: 'should be refused' }),
        ).rejects.toThrow(/not allowed|refused|invalid transition/i);
      }
      const reloaded = await payments.findOneByOrFail({ id: payment.id });
      expect(reloaded.state).toBe(terminal);
      expect(await events.count({ where: { paymentId: payment.id } })).toBe(0);
    }
  });

  it('US-11/D-10: Unknown -> Refunded is refused (must go through Failed)', async () => {
    const payment = await createPaymentAt(PaymentState.Unknown);

    await expect(
      service.transition(payment.id, { to: PaymentState.Refunded, reason: 'auto refund' }),
    ).rejects.toThrow(/not allowed|refused|invalid transition/i);

    expect((await payments.findOneByOrFail({ id: payment.id })).state).toBe(PaymentState.Unknown);
    expect(await events.count({ where: { paymentId: payment.id } })).toBe(0);
  });

  it('US-11: an allowed transition writes a PaymentEvent with reason (and audit row) in the same transaction', async () => {
    const payment = await createPayment();

    const updated = await service.transition(payment.id, {
      to: PaymentState.FundsHeld,
      reason: 'fraud checks pass and wallet has enough funds',
      actorUserId: ownerId,
    });

    expect(updated.state).toBe(PaymentState.FundsHeld);
    const rows = await events.find({ where: { paymentId: payment.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      fromState: PaymentState.Initiated,
      toState: PaymentState.FundsHeld,
      reason: 'fraud checks pass and wallet has enough funds',
    });
    expect(rows[0].createdAt).toBeInstanceOf(Date);

    const auditRows = await audits.find({ where: { entityId: payment.id } });
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].action).toMatch(/PAYMENT_TRANSITION|FundsHeld/);
  });

  it('applyBillerResult CONFIRMED completes from SentToBiller; a duplicate confirmation is a no-op with no second event', async () => {
    const payment = await createPaymentAt(PaymentState.SentToBiller);

    const first = await service.applyBillerResult({
      reference: payment.reference,
      outcome: 'CONFIRMED',
      reason: 'biller confirms',
    });
    expect(first.applied).toBe(true);
    expect(first.payment.state).toBe(PaymentState.Completed);

    const second = await service.applyBillerResult({
      reference: payment.reference,
      outcome: 'CONFIRMED',
      reason: 'biller confirms again',
    });
    expect(second.applied).toBe(false);
    expect(second.payment.state).toBe(PaymentState.Completed);

    const rows = await events.find({ where: { paymentId: payment.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      fromState: PaymentState.SentToBiller,
      toState: PaymentState.Completed,
    });
  });

  it('applyBillerResult TIMEOUT moves SentToBiller -> Unknown, and REFUSED then moves Unknown -> Failed then auto-refunds (US-32/HC3)', async () => {
    const payment = await createPaymentAt(PaymentState.SentToBiller);

    const timedOut = await service.applyBillerResult({
      reference: payment.reference,
      outcome: 'TIMEOUT',
      reason: 'no answer within timeout',
    });
    expect(timedOut.applied).toBe(true);
    expect(timedOut.payment.state).toBe(PaymentState.Unknown);

    // Re-applying TIMEOUT while already Unknown is a duplicate no-op.
    const again = await service.applyBillerResult({
      reference: payment.reference,
      outcome: 'TIMEOUT',
      reason: 'no answer within timeout',
    });
    expect(again.applied).toBe(false);
    expect(await events.count({ where: { paymentId: payment.id } })).toBe(1);

    const refused = await service.applyBillerResult({
      reference: payment.reference,
      outcome: 'REFUSED',
      reason: 'biller later refuses',
    });
    expect(refused.applied).toBe(true);
    expect(refused.payment.state).toBe(PaymentState.Refunded);

    const rows = await events.find({
      where: { paymentId: payment.id },
      order: { createdAt: 'ASC' },
    });
    expect(rows.map((event) => event.toState)).toEqual([
      PaymentState.Unknown,
      PaymentState.Failed,
      PaymentState.Refunded,
    ]);
  });

  it('applyBillerResult with an unknown reference is NotFound', async () => {
    await expect(
      service.applyBillerResult({
        reference: `PAY-${randomUUID()}`,
        outcome: 'CONFIRMED',
        reason: 'biller confirms',
      }),
    ).rejects.toThrow(/not found/i);
  });

  it('US-30: fetching an Unknown payment reports PROCESSING with a being-processed message, not a failure', async () => {
    const payment = await createPaymentAt(PaymentState.Unknown);

    const response = await request(app.getHttpServer())
      .get(`/payments/${payment.reference}`)
      .set('Authorization', `Bearer ${tokenFor(ownerId)}`)
      .expect(200);

    expect(response.body.status).toBe('PROCESSING');
    expect(String(response.body.message ?? response.body.statusMessage ?? '')).toMatch(/being processed/i);
    expect(response.body.state).toBe(PaymentState.Unknown);
  });

  it('US-30: fetching another user\'s payment (or an unknown reference) is 404', async () => {
    const payment = await createPaymentAt(PaymentState.Unknown);

    await request(app.getHttpServer())
      .get(`/payments/${payment.reference}`)
      .set('Authorization', `Bearer ${tokenFor(otherId)}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/payments/PAY-${randomUUID()}`)
      .set('Authorization', `Bearer ${tokenFor(ownerId)}`)
      .expect(404);
  });

  it('US-30: fetching a non-Unknown payment reports its own state as status', async () => {
    const payment = await createPaymentAt(PaymentState.Completed);

    const response = await request(app.getHttpServer())
      .get(`/payments/${payment.reference}`)
      .set('Authorization', `Bearer ${tokenFor(ownerId)}`)
      .expect(200);

    expect(response.body.status).toBe(PaymentState.Completed);
    expect(response.body.reference).toBe(payment.reference);
  });
});
