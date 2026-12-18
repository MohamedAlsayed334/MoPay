import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  IsNull,
  LessThanOrEqual,
  Repository,
} from 'typeorm';
import {
  AccountsWalletService,
  InsufficientFundsError,
} from '../accounts-wallet/accounts-wallet.service';
import {
  REFUND_PORT,
  RefundPort,
  RefundView,
} from '../accounts-wallet/refund.port';
import {
  BILLER_CLEARING_SYSTEM_CODE,
  FEE_INCOME_SYSTEM_CODE,
} from '../accounts-wallet/wallet.entity';
import { BillerCatalogService } from '../biller-catalog/biller-catalog.service';
import { BillerPayOutcome } from '../biller-integration/biller-gateway';
import { BillerGatewayFactory } from '../biller-integration/biller-gateway.factory';
import {
  AttemptOutcome,
  AttemptType,
} from '../biller-integration/payment-attempt.entity';
import { PaymentAttemptService } from '../biller-integration/payment-attempt.service';
import { FeesService } from '../fees/fees.service';
import { UserRole } from '../auth/user-role.enum';
import { FraudService } from '../fraud/fraud.service';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import {
  assertNonNegativeMoney,
  assertPositiveMoney,
  centsToMoney,
  moneyToCents,
} from '../platform/money/money';
import { UUID_PATTERN } from '../platform/validation/uuid';
import { Payment, PaymentState } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { PaymentFraudHistoryAdapter } from './payment-fraud-history.adapter';
import { Inquiry } from './inquiry.entity';
import {
  OUTBOX_EVENT_TYPE_BY_STATE,
  OutboxEvent,
  OutboxStatus,
} from './outbox-event.entity';
import { handlerFor, type BillerOutcome } from './payment-states';

export const PAYMENT_CLOCK = Symbol('PAYMENT_CLOCK');
export interface PaymentClock {
  now(): Date;
}

export const PAYMENT_REQUERY_CONFIG = Symbol('PAYMENT_REQUERY_CONFIG');
export interface PaymentRequeryConfig {
  /** Delay in minutes before each re-query attempt (1-based by attempt index). */
  delaysMinutes: number[];
  maxAttempts: number;
  /** D-11: minutes to wait for an async biller callback before Unknown. */
  callbackTimeoutMinutes?: number;
}

export interface TopUpNetCallbackPayload {
  reference?: unknown;
  status?: unknown;
  billerReference?: unknown;
  reason?: unknown;
}

export interface TopUpNetCallbackResult {
  applied: boolean;
  reference: string;
  state: PaymentState;
}

export type { BillerOutcome } from './payment-states';

export interface CreatePaymentParams {
  initiatedByUserId: string;
  payerWalletId: string;
  billerServiceId: string;
  accountRef: string;
  amount: string;
  fee: string;
  total?: string;
  reference?: string;
  idempotencyKey?: string | null;
  requestHash?: string | null;
  reason?: string | null;
}

export interface PayParams {
  inquiryId?: string;
  billerServiceId?: string;
  accountRef?: string;
  amount?: string;
  fee?: string;
}

/** Same requester, same key, different body (D-14, US-10). */
export class IdempotencyKeyReusedError extends ConflictException {
  readonly code = 'IDEMPOTENCY_KEY_REUSED';

  constructor(
    message = 'Idempotency key was already used with a different request body',
  ) {
    super({ code: 'IDEMPOTENCY_KEY_REUSED', message });
    this.name = 'IdempotencyKeyReusedError';
  }
}

/** D-6: the inquiry snapshot is older than its 10-minute (configurable) TTL. */
export class InquiryExpiredError extends BadRequestException {
  readonly code = 'INQUIRY_EXPIRED';

  constructor(message = 'Inquiry has expired; please inquire again') {
    super({ code: 'INQUIRY_EXPIRED', message });
    this.name = 'InquiryExpiredError';
  }
}

/** D-6: the inquiry snapshot already produced a payment. */
export class InquiryAlreadyUsedError extends ConflictException {
  readonly code = 'INQUIRY_ALREADY_USED';

  constructor(message = 'Inquiry was already used for a payment') {
    super({ code: 'INQUIRY_ALREADY_USED', message });
    this.name = 'InquiryAlreadyUsedError';
  }
}

export interface TransitionParams {
  to: PaymentState;
  reason?: string;
  actorUserId?: string | null;
}

export interface ApplyBillerResultParams {
  reference: string;
  outcome: BillerOutcome;
  reason?: string;
  actorUserId?: string | null;
}

export interface ApplyBillerResultResult {
  applied: boolean;
  payment: Payment;
}

export interface PaymentStatusView {
  id: string;
  reference: string;
  state: PaymentState;
  status: string;
  message: string;
  amount: string;
  fee: string;
  total: string;
  billerServiceId: string;
  accountRef: string;
  reason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Kept for callers; derived from the state handlers so the two cannot drift. */
export const ALLOWED_TRANSITIONS: Record<PaymentState, PaymentState[]> =
  Object.values(PaymentState).reduce((transitions, state) => {
    transitions[state] = [...handlerFor(state).allowedTargets()];
    return transitions;
  }, {} as Record<PaymentState, PaymentState[]>);

export const TERMINAL_STATES: PaymentState[] = Object.values(PaymentState).filter(
  (state) => handlerFor(state).allowedTargets().length === 0,
);

function hashPayRequest(body: {
  billerServiceId: string;
  accountRef: string;
  amount: string;
  fee: string;
}): string {
  const canonical = JSON.stringify([
    body.billerServiceId,
    body.accountRef,
    body.amount,
    body.fee,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  if (code === '23505') return true;
  const driverError = (err as { driverError?: { code?: string } })?.driverError;
  return driverError?.code === '23505';
}

@Injectable()
export class PaymentProcessingService {
  private readonly logger = new Logger(PaymentProcessingService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Payment)
    private readonly payments: Repository<Payment>,
    @InjectRepository(PaymentEvent)
    private readonly events: Repository<PaymentEvent>,
    @InjectRepository(Inquiry)
    private readonly inquiries: Repository<Inquiry>,
    private readonly wallets: AccountsWalletService,
    @Inject(REFUND_PORT)
    private readonly refunds: RefundPort,
    private readonly billerCatalog: BillerCatalogService,
    private readonly gateways: BillerGatewayFactory,
    private readonly paymentAttempts: PaymentAttemptService,
    private readonly fees: FeesService,
    private readonly fraud: FraudService,
    private readonly fraudHistory: PaymentFraudHistoryAdapter,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
    @Inject(PAYMENT_CLOCK)
    private readonly clock: PaymentClock,
    @Inject(PAYMENT_REQUERY_CONFIG)
    private readonly requeryConfig: PaymentRequeryConfig,
  ) {}

  private now(): Date {
    return this.clock.now();
  }

  private scheduleNextRequery(payment: Payment, now: Date): void {
    const { delaysMinutes, maxAttempts } = this.requeryConfig;
    const nextAttempt = payment.requeryCount + 1;
    if (nextAttempt > maxAttempts) {
      payment.nextRequeryAt = null;
      return;
    }
    const delayMinutes = delaysMinutes[Math.min(nextAttempt - 1, delaysMinutes.length - 1)];
    payment.nextRequeryAt = new Date(now.getTime() + delayMinutes * 60_000);
  }

  /**
   * US-10/HC1 pay command. The idempotency key is scoped to the requester
   * (D-14): a replay with the same body returns the stored result without
   * creating another payment, a different body is 409
   * IDEMPOTENCY_KEY_REUSED, and the UNIQUE constraint settles races.
   */
  async pay(
    requesterUserId: string,
    params: PayParams,
    idempotencyKey: string | undefined,
  ): Promise<PaymentStatusView> {
    const key = String(idempotencyKey ?? '').trim();
    if (!key) {
      throw new BadRequestException('Idempotency-Key header is required');
    }
    if (key.length > 128) {
      throw new BadRequestException(
        'Idempotency-Key header must be at most 128 characters',
      );
    }

    if (params?.inquiryId !== undefined) {
      return this.payFromInquiry(
        requesterUserId,
        String(params.inquiryId ?? '').trim(),
        key,
      );
    }

    const billerServiceId = String(params?.billerServiceId ?? '').trim();
    if (!UUID_PATTERN.test(billerServiceId)) {
      throw new BadRequestException('billerServiceId must be a UUID');
    }
    const accountRef = String(params?.accountRef ?? '').trim();
    if (!accountRef || accountRef.length > 255) {
      throw new BadRequestException(
        'accountRef is required and must be at most 255 characters',
      );
    }
    const amount = assertPositiveMoney(String(params?.amount ?? ''));
    const fee = assertNonNegativeMoney(String(params?.fee ?? ''));
    const total = centsToMoney(moneyToCents(amount) + moneyToCents(fee));
    const requestHash = hashPayRequest({
      billerServiceId,
      accountRef,
      amount,
      fee,
    });

    const existing = await this.findByIdempotencyKey(requesterUserId, key);
    if (existing) {
      return this.replayOrConflict(existing, requestHash);
    }

    const wallet = await this.wallets.getWalletByOwner(requesterUserId);

    let created: Payment;
    try {
      created = await this.dataSource.transaction((manager) =>
        this.insertInitiatedPayment(manager, {
          requesterUserId,
          payerWalletId: wallet.id,
          billerServiceId,
          accountRef,
          amount,
          fee,
          total,
          key,
          requestHash,
          auditReason: 'pay request accepted',
        }),
      );
    } catch (err) {
      // The UNIQUE(initiated_by_user_id, idempotency_key) constraint lost
      // a race with an identical/key-sharing request; replay its result.
      return this.replayAfterIdempotencyRace(err, requesterUserId, key, requestHash);
    }
    const rejected = await this.rejectOnFraud(created.id, requesterUserId);
    if (rejected) {
      return rejected;
    }
    return this.toPaymentStatusView(created);
  }

  /**
   * T12/US-31/HC4: puts the payment total on hold from the payer wallet and
   * moves the payment to FundsHeld. When the wallet has not enough available
   * funds, the payment is Rejected with reason INSUFFICIENT_FUNDS. The wallet
   * row lock, the hold and the state change run in ONE transaction so a
   * concurrent pay on the same wallet cannot overspend and money cannot be
   * held without the matching payment state.
   */
  async holdForPayment(paymentId: string): Promise<Payment> {
    return this.dataSource.transaction(async (manager) => {
      const payment = await this.lockPaymentById(manager, paymentId);
      if (payment.state !== PaymentState.Initiated) {
        throw new BadRequestException(
          `Cannot hold funds: payment is ${payment.state}, only an Initiated payment can be held`,
        );
      }

      try {
        await this.wallets.hold({
          walletId: payment.payerWalletId,
          amount: payment.total,
          paymentId: payment.id,
          transactionId: randomUUID(),
          actorUserId: payment.initiatedByUserId,
          reason: 'hold funds for payment',
          entityManager: manager,
        });
      } catch (err) {
        if (!(err instanceof InsufficientFundsError)) throw err;
        return this.applyTransition(manager, payment, PaymentState.Rejected, {
          reason: 'INSUFFICIENT_FUNDS',
          actorUserId: payment.initiatedByUserId,
        });
      }

      return this.applyTransition(manager, payment, PaymentState.FundsHeld, {
        reason: 'wallet funds held',
        actorUserId: payment.initiatedByUserId,
      });
    });
  }

  /**
   * US-9/D-6 happy-path pay from an inquiry snapshot: creates the payment
   * Initiated, holds funds, sends it to the biller, and on confirmation
   * completes it and settles amount + fee from the payer's held funds.
   */
  private async payFromInquiry(
    requesterUserId: string,
    inquiryId: string,
    key: string,
  ): Promise<PaymentStatusView> {
    if (!UUID_PATTERN.test(inquiryId)) {
      throw new BadRequestException('inquiryId must be a UUID');
    }
    const requestHash = createHash('sha256')
      .update(JSON.stringify(['inquiry', inquiryId]))
      .digest('hex');

    const existing = await this.findByIdempotencyKey(requesterUserId, key);
    if (existing) {
      return this.replayOrConflict(existing, requestHash);
    }

    const inquiry = await this.inquiries.findOne({
      where: { id: inquiryId },
    });
    this.assertInquiryUsable(inquiry, requesterUserId);
    // US-6: paying a bill is new work, so a disabled service/biller is refused.
    const { biller } = await this.billerCatalog.getActiveServiceAndBiller(
      inquiry.billerServiceId,
    );

    const wallet = await this.wallets.getWalletByOwner(requesterUserId);

    let created: Payment;
    try {
      created = await this.dataSource.transaction(async (manager) => {
        const inquiryRepo = manager.getRepository(Inquiry);
        const lockedInquiry = await inquiryRepo.findOne({
          where: { id: inquiryId },
          lock: { mode: 'pessimistic_write' },
        });
        this.assertInquiryUsable(lockedInquiry, requesterUserId);
        const payment = await this.insertInitiatedPayment(manager, {
          requesterUserId,
          payerWalletId: wallet.id,
          billerServiceId: lockedInquiry.billerServiceId,
          accountRef: lockedInquiry.accountRef,
          amount: lockedInquiry.amount,
          fee: lockedInquiry.fee,
          total: lockedInquiry.total,
          key,
          requestHash,
          auditReason: 'pay request accepted from inquiry snapshot',
          auditDetails: { inquiryId },
        });
        lockedInquiry.paymentId = payment.id;
        await inquiryRepo.save(lockedInquiry);
        return payment;
      });
    } catch (err) {
      return this.replayAfterIdempotencyRace(err, requesterUserId, key, requestHash);
    }

    // T11/US-18/US-19/US-21: fraud checks run after the payment exists
    // (so the attempt counts) and before money is held.
    const rejected = await this.rejectOnFraud(created.id, requesterUserId);
    if (rejected) {
      return rejected;
    }

    const held = await this.holdForPayment(created.id);
    if (held.state !== PaymentState.FundsHeld) {
      return this.toPaymentStatusView(held);
    }

    const sent = await this.transition(created.id, {
      to: PaymentState.SentToBiller,
      reason: 'sent to biller',
      actorUserId: requesterUserId,
    });

    const gateway = this.gateways.forBiller(biller.code);
    const startedAt = Date.now();
    let result: BillerPayOutcome;
    try {
      result = await gateway.pay({
        reference: sent.reference,
        accountRef: sent.accountRef,
        amount: sent.amount,
      });
    } catch (err) {
      await this.paymentAttempts.record({
        paymentId: sent.id,
        attemptType: AttemptType.SEND,
        requestPayload: {
          reference: sent.reference,
          accountRef: sent.accountRef,
          amount: sent.amount,
        },
        outcome: AttemptOutcome.ERROR,
        billerErrorCode: 'BILLER_ERROR',
        durationMs: Date.now() - startedAt,
      });
      throw err;
    }

    await this.paymentAttempts.record({
      paymentId: sent.id,
      attemptType: AttemptType.SEND,
      requestPayload: {
        reference: sent.reference,
        accountRef: sent.accountRef,
        amount: sent.amount,
      },
      responsePayload: result,
      billerErrorCode: result.outcome === 'REFUSED' ? result.reason : null,
      outcome:
        result.outcome === 'CONFIRMED'
          ? AttemptOutcome.CONFIRMED
          : result.outcome === 'REFUSED'
            ? AttemptOutcome.REFUSED
            : result.outcome === 'ACCEPTED'
              ? AttemptOutcome.ACCEPTED
              : AttemptOutcome.TIMEOUT,
      durationMs: Date.now() - startedAt,
    });

    if (result.outcome === 'ACCEPTED') {
      // D-11: stay SentToBiller until the callback; if no callback arrives
      // in the configured window, the poller moves the payment to Unknown.
      const timeoutMinutes = this.requeryConfig.callbackTimeoutMinutes ?? 30;
      await this.dataSource.transaction(async (manager) => {
        const locked = await manager.findOne(Payment, {
          where: { id: sent.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked || locked.state !== PaymentState.SentToBiller) return;
        locked.nextRequeryAt = new Date(
          this.now().getTime() + timeoutMinutes * 60_000,
        );
        await manager.save(Payment, locked);
      });
      const latest = await this.payments.findOneByOrFail({ id: sent.id });
      return this.toPaymentStatusView(latest);
    }

    if (result.outcome === 'CONFIRMED') {
      const applied = await this.dataSource.transaction((manager) =>
        this.confirmAndSettle(manager, sent, requesterUserId),
      );
      return this.toPaymentStatusView(applied.payment);
    }

    if (result.outcome === 'REFUSED') {
      const applied = await this.applyBillerResult({
        reference: sent.reference,
        outcome: 'REFUSED',
        reason: result.reason,
        actorUserId: requesterUserId,
      });
      return this.toPaymentStatusView(applied.payment);
    }

    const applied = await this.dataSource.transaction(async (manager) => {
      const result = await this.applyBillerResultWithManager(manager, {
        reference: sent.reference,
        outcome: 'TIMEOUT',
        reason: 'biller did not answer in time',
        actorUserId: requesterUserId,
      });
      if (result.applied && result.payment.state === PaymentState.Unknown) {
        this.scheduleNextRequery(result.payment, this.now());
        await manager.save(Payment, result.payment);
      }
      return result;
    });
    return this.toPaymentStatusView(applied.payment);
  }

  /**
   * T11: runs the fraud chain for a just-created Initiated payment on any
   * pay path. A rejection and any velocity AUTO block commit in the same
   * transaction as Initiated -> Rejected. Returns the rejected view, or
   * null when the payment may continue.
   */
  private async rejectOnFraud(
    paymentId: string,
    requesterUserId: string,
  ): Promise<PaymentStatusView | null> {
    const profile = await this.wallets.getPayerProfile(requesterUserId);
    const decision = await this.dataSource.transaction(async (manager) => {
      const locked = await this.lockPaymentById(manager, paymentId);
      const outcome = await this.fraud.evaluatePayment(
        {
          userId: requesterUserId,
          role: profile.role,
          verificationLevel: profile.verificationLevel,
          amount: locked.amount,
          paymentId: locked.id,
        },
        this.fraudHistory,
        manager,
      );
      if (!outcome.allowed) {
        await this.applyTransition(manager, locked, PaymentState.Rejected, {
          reason: outcome.reason,
          actorUserId: requesterUserId,
        });
      }
      return outcome;
    });
    if (decision.allowed) {
      return null;
    }
    const rejected = await this.payments.findOneByOrFail({ id: paymentId });
    return this.toPaymentStatusView(rejected);
  }

  /**
   * D-6: an inquiry must belong to the requester, be unused and unexpired.
   * Runs before the transaction and again under the row lock.
   */
  private assertInquiryUsable(
    inquiry: Inquiry | null,
    requesterUserId: string,
  ): asserts inquiry is Inquiry {
    if (!inquiry || inquiry.requesterUserId !== requesterUserId) {
      throw new NotFoundException('Inquiry not found');
    }
    if (inquiry.paymentId) {
      throw new InquiryAlreadyUsedError();
    }
    if (inquiry.expiresAt.getTime() <= Date.now()) {
      throw new InquiryExpiredError();
    }
  }

  /**
   * US-9: Completed and the settlement ledger entries commit in ONE
   * transaction (ADR-0002), so a crash cannot charge nothing after Completed.
   */
  private async confirmAndSettle(
    manager: EntityManager,
    payment: Payment,
    requesterUserId: string,
  ): Promise<ApplyBillerResultResult> {
    const applied = await this.applyBillerResultWithManager(manager, {
      reference: payment.reference,
      outcome: 'CONFIRMED',
      reason: 'biller confirmed payment',
      actorUserId: requesterUserId,
    });
    if (applied.applied) {
      await this.settleCompletedPayment(manager, applied.payment);
    }
    return applied;
  }

  /**
   * US-27: a payer requests a refund of their own Completed payment. Payment
   * Processing validates the payment and calls the Accounts & Wallet refund
   * port; AW owns the Refund record and all money movement (ADR-0003).
   */
  async requestRefund(
    reference: string,
    requesterUserId: string,
    reason?: string | null,
  ): Promise<RefundView> {
    const payment = await this.payments.findOne({
      where: { reference: String(reference ?? '').trim() },
    });
    if (!payment || payment.initiatedByUserId !== requesterUserId) {
      throw new NotFoundException('Payment not found');
    }
    if (payment.state !== PaymentState.Completed) {
      throw new BadRequestException(
        `Cannot refund a payment in state ${payment.state}; only Completed payments can be refunded`,
      );
    }
    return this.refunds.requestRefund({
      paymentId: payment.id,
      requestedByUserId: requesterUserId,
      amount: payment.amount,
      fee: payment.fee,
      reason,
    });
  }

  /**
   * US-13: poll DB-scheduled Unknown payments and resolve them via the
   * biller re-query + ApplyBillerResult. Never routes through the broker.
   */
  async processDueRequeries(): Promise<{ processed: number }> {
    const now = this.now();
    const timeoutMinutes = this.requeryConfig.callbackTimeoutMinutes ?? 30;
    const callbackCutoff = new Date(now.getTime() - timeoutMinutes * 60_000);
    const due = await this.payments.find({
      where: [
        { state: PaymentState.Unknown, nextRequeryAt: LessThanOrEqual(now) },
        { state: PaymentState.SentToBiller, nextRequeryAt: LessThanOrEqual(now) },
        {
          state: PaymentState.SentToBiller,
          nextRequeryAt: IsNull(),
          updatedAt: LessThanOrEqual(callbackCutoff),
        },
      ],
      order: { nextRequeryAt: 'ASC', createdAt: 'ASC' },
      take: 50,
    });

    let processed = 0;
    for (const candidate of due) {
      // Phase 1 (short tx): claim the due payment with a lease so another
      // poller does not pick it up while we call the biller outside the tx.
      const claimed = await this.dataSource.transaction(async (manager) => {
        const payment = await manager.findOne(Payment, {
          where: { id: candidate.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!payment) return null;
        const isDueUnknown =
          payment.state === PaymentState.Unknown &&
          payment.nextRequeryAt !== null &&
          payment.nextRequeryAt.getTime() <= now.getTime();
        // D-11 crash recovery: an accepted payment whose callback schedule
        // was never persisted is still recovered after the timeout.
        const isOverdueSentToBiller =
          payment.state === PaymentState.SentToBiller &&
          (payment.nextRequeryAt === null
            ? payment.updatedAt.getTime() <= callbackCutoff.getTime()
            : payment.nextRequeryAt.getTime() <= now.getTime());
        if (!isDueUnknown && !isOverdueSentToBiller) {
          return null;
        }
        payment.nextRequeryAt = new Date(now.getTime() + 30_000);
        await manager.save(Payment, payment);
        return {
          paymentId: payment.id,
          reference: payment.reference,
          accountRef: payment.accountRef,
          billerServiceId: payment.billerServiceId,
          requeryCount: payment.requeryCount,
          state: payment.state,
        };
      });
      if (!claimed) continue;

      if (claimed.state === PaymentState.SentToBiller) {
        // D-11: async biller accepted but no callback arrived in the window.
        const did = await this.dataSource.transaction(async (manager) => {
          const payment = await manager.findOne(Payment, {
            where: { id: claimed.paymentId },
            lock: { mode: 'pessimistic_write' },
          });
          if (!payment || payment.state !== PaymentState.SentToBiller) {
            return false;
          }
          const applied = await this.applyBillerResultWithManager(manager, {
            reference: payment.reference,
            outcome: 'TIMEOUT',
            reason: 'no callback from biller before timeout',
            actorUserId: null,
          });
          if (applied.applied && applied.payment.state === PaymentState.Unknown) {
            this.scheduleNextRequery(applied.payment, now);
            await manager.save(Payment, applied.payment);
          }
          return applied.applied;
        });
        if (did) processed += 1;
        continue;
      }

      // Phase 2 (no tx): call the biller over the network.
      const { biller } = await this.billerCatalog.getServiceAndBiller(
        claimed.billerServiceId,
      );
      const gateway = this.gateways.forBiller(biller.code);
      const requestPayload = {
        reference: claimed.reference,
        accountRef: claimed.accountRef,
      };
      const startedAt = Date.now();
      let result: BillerPayOutcome | null = null;
      let errorCode: string | null = null;
      try {
        result = await gateway.requery(requestPayload);
      } catch {
        errorCode = 'BILLER_ERROR';
      }

      await this.paymentAttempts.record({
        paymentId: claimed.paymentId,
        attemptType: AttemptType.REQUERY,
        requestPayload,
        responsePayload: result as unknown as Record<string, unknown> | null,
        billerErrorCode:
          errorCode ?? (result?.outcome === 'REFUSED' ? result.reason : null),
        outcome: errorCode
          ? AttemptOutcome.ERROR
          : result?.outcome === 'CONFIRMED'
            ? AttemptOutcome.CONFIRMED
            : result?.outcome === 'REFUSED'
              ? AttemptOutcome.REFUSED
              : AttemptOutcome.TIMEOUT,
        durationMs: Date.now() - startedAt,
      });

      // Phase 3 (short tx): apply the outcome or schedule the next attempt.
      const did = await this.dataSource.transaction(async (manager) => {
        const payment = await manager.findOne(Payment, {
          where: { id: claimed.paymentId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!payment || payment.state !== PaymentState.Unknown) {
          return false;
        }

        payment.requeryCount = claimed.requeryCount + 1;

        if (
          result &&
          (result.outcome === 'CONFIRMED' || result.outcome === 'REFUSED')
        ) {
          const applied = await this.applyBillerResultWithManager(manager, {
            reference: payment.reference,
            outcome: result.outcome,
            reason:
              result.outcome === 'CONFIRMED'
                ? 'biller confirmed on re-query'
                : result.reason,
            actorUserId: null,
          });
          if (applied.applied) {
            if (result.outcome === 'CONFIRMED') {
              await this.settleCompletedPayment(manager, applied.payment);
            }
            applied.payment.nextRequeryAt = null;
            applied.payment.requeryCount = payment.requeryCount;
            await manager.save(Payment, applied.payment);
          } else {
            // Already resolved by another path; clear schedule to avoid loops.
            payment.nextRequeryAt = null;
            await manager.save(Payment, payment);
          }
          return true;
        }

        // TIMEOUT, error or no clear answer: schedule the next attempt, or
        // stop after the last one and leave the payment Unknown for reconciliation.
        this.scheduleNextRequery(payment, now);
        await manager.save(Payment, payment);
        return true;
      });
      if (did) processed += 1;
    }

    return { processed };
  }

  /**
   * US-9: convert the held total into final charges (amount + fee).
   * US-17/D-8: an agent-initiated payment also earns the agent a commission
   * of 40% of the fee actually charged (D-7, rounded half-up), credited from
   * FEE_INCOME to the agent's wallet in the same transaction. Failed,
   * rejected or unknown payments never reach this method, so they never
   * earn commission.
   */
  private async settleCompletedPayment(
    manager: EntityManager,
    payment: Payment,
  ): Promise<void> {
    const billerClearingWalletId = await this.wallets.getSystemWalletId(
      BILLER_CLEARING_SYSTEM_CODE,
      manager,
    );
    const feeIncomeWalletId = await this.wallets.getSystemWalletId(
      FEE_INCOME_SYSTEM_CODE,
      manager,
    );
    await this.wallets.settle({
      payerWalletId: payment.payerWalletId,
      billerClearingWalletId,
      feeIncomeWalletId,
      amount: payment.amount,
      fee: payment.fee,
      paymentId: payment.id,
      transactionId: randomUUID(),
      actorUserId: payment.initiatedByUserId,
      reason: 'settle completed payment',
      entityManager: manager,
    });

    const profile = await this.wallets.getPayerProfile(
      payment.initiatedByUserId,
      manager,
    );
    if (profile.role !== UserRole.AGENT) return;

    const commission = this.fees.calculateCommission(payment.fee);
    if (moneyToCents(commission) <= 0n) return;

    await this.wallets.creditCommission({
      agentWalletId: payment.payerWalletId,
      feeIncomeWalletId,
      commission,
      paymentId: payment.id,
      transactionId: randomUUID(),
      actorUserId: payment.initiatedByUserId,
      reason: 'agent commission on completed payment (US-17)',
      entityManager: manager,
    });
  }

  private async insertInitiatedPayment(
    manager: EntityManager,
    params: {
      requesterUserId: string;
      payerWalletId: string;
      billerServiceId: string;
      accountRef: string;
      amount: string;
      fee: string;
      total: string;
      key: string;
      requestHash: string;
      auditReason: string;
      auditDetails?: Record<string, unknown>;
    },
  ): Promise<Payment> {
    const repo = manager.getRepository(Payment);
    const payment = await repo.save(
      repo.create({
        reference: `PAY-${randomUUID()}`,
        initiatedByUserId: params.requesterUserId,
        payerWalletId: params.payerWalletId,
        billerServiceId: params.billerServiceId,
        accountRef: params.accountRef,
        amount: params.amount,
        fee: params.fee,
        total: params.total,
        state: PaymentState.Initiated,
        reason: null,
        idempotencyKey: params.key,
        requestHash: params.requestHash,
      }),
    );
    await this.audit.record(manager, {
      actorUserId: params.requesterUserId,
      action: 'PAYMENT_CREATED',
      entityType: 'Payment',
      entityId: payment.id,
      reason: params.auditReason,
      details: {
        reference: payment.reference,
        billerServiceId: params.billerServiceId,
        accountRef: params.accountRef,
        amount: params.amount,
        fee: params.fee,
        total: params.total,
        ...(params.auditDetails ?? {}),
      },
    });
    return payment;
  }

  private async replayAfterIdempotencyRace(
    err: unknown,
    requesterUserId: string,
    key: string,
    requestHash: string,
  ): Promise<PaymentStatusView> {
    if (!isUniqueViolation(err)) throw err;
    const winner = await this.findByIdempotencyKey(requesterUserId, key);
    if (!winner) throw err;
    return this.replayOrConflict(winner, requestHash);
  }

  private findByIdempotencyKey(
    requesterUserId: string,
    idempotencyKey: string,
  ): Promise<Payment | null> {
    return this.payments.findOne({
      where: { initiatedByUserId: requesterUserId, idempotencyKey },
    });
  }

  /** Creates an Initiated payment row (minimal, for this and later tickets). */
  async createPayment(params: CreatePaymentParams): Promise<Payment> {
    const total =
      params.total ??
      centsToMoney(moneyToCents(params.amount) + moneyToCents(params.fee));
    return this.payments.save(
      this.payments.create({
        reference: params.reference ?? `PAY-${randomUUID()}`,
        initiatedByUserId: params.initiatedByUserId,
        payerWalletId: params.payerWalletId,
        billerServiceId: params.billerServiceId,
        accountRef: params.accountRef,
        amount: params.amount,
        fee: params.fee,
        total,
        state: PaymentState.Initiated,
        reason: params.reason ?? null,
        idempotencyKey: params.idempotencyKey ?? null,
        requestHash: params.requestHash ?? null,
      }),
    );
  }

  /**
   * US-11: refuses any transition not in the 9 allowed (including anything
   * out of a terminal state and Unknown -> Refunded), changing nothing on
   * refusal. On success writes the PaymentEvent + audit row in the same
   * transaction as the state change, under a row lock.
   */
  async transition(
    paymentId: string,
    params: TransitionParams,
  ): Promise<Payment> {
    return this.dataSource.transaction(async (manager) => {
      const payment = await this.lockPaymentById(manager, paymentId);
      return this.applyTransition(manager, payment, params.to, params);
    });
  }

  /**
   * The single idempotent entry point for biller results (phase2-spec §2):
   * locks the payment row; CONFIRMED -> Completed, REFUSED -> Failed (then
   * hold release -> Refunded when a hold exists), TIMEOUT -> Unknown from
   * SentToBiller or Unknown. Duplicates, terminal states and already-applied
   * outcomes are no-ops returning { applied: false, payment } with no new
   * PaymentEvent. Unknown reference -> NotFound.
   */
  async applyBillerResult(
    params: ApplyBillerResultParams,
  ): Promise<ApplyBillerResultResult> {
    return this.dataSource.transaction((manager) =>
      this.applyBillerResultWithManager(manager, params),
    );
  }

  /**
   * ADR-0002: internal reconciliation command path. Runs ApplyBillerResult in
   * one transaction and settles a CONFIRMED outcome so a resolved Unknown
   * payment never leaves held money behind.
   */
  async resolveBillerResultFromReconciliation(
    params: ApplyBillerResultParams,
  ): Promise<ApplyBillerResultResult> {
    return this.dataSource.transaction(async (manager) => {
      const applied = await this.applyBillerResultWithManager(manager, params);
      if (!applied.applied) return applied;
      if (applied.payment.state === PaymentState.Completed) {
        await this.settleCompletedPayment(manager, applied.payment);
      }
      if (applied.payment.nextRequeryAt !== null) {
        applied.payment.nextRequeryAt = null;
        await manager.save(Payment, applied.payment);
      }
      return applied;
    });
  }

  /**
   * US-14/HC6: public TopUpNet callback entry point. Success -> CONFIRMED
   * (Completed + settlement in one transaction), failed -> REFUSED (Failed +
   * auto-refund). Duplicates are ignored and logged; an unknown reference
   * is rejected with 404 and logged. Every known callback is recorded as a
   * CALLBACK payment attempt.
   */
  async handleTopUpNetCallback(
    payload: TopUpNetCallbackPayload,
  ): Promise<TopUpNetCallbackResult> {
    const reference = String(payload?.reference ?? '').trim();
    const rawStatus = String(payload?.status ?? '').trim().toLowerCase();
    if (!reference) {
      throw new BadRequestException('reference is required');
    }
    if (rawStatus !== 'success' && rawStatus !== 'failed') {
      throw new BadRequestException('status must be success or failed');
    }

    const payment = await this.payments.findOne({ where: { reference } });
    if (!payment) {
      this.logger.warn(
        `TopUpNet callback rejected: unknown reference ${reference}`,
      );
      await this.dataSource.transaction((manager) =>
        this.audit.record(manager, {
          actorUserId: null,
          action: 'TOPUPNET_CALLBACK_UNKNOWN_REFERENCE',
          entityType: 'Payment',
          entityId: reference,
          reason: `TopUpNet callback rejected: unknown reference ${reference}`,
          details: { ...payload, reference, status: rawStatus },
        }),
      );
      throw new NotFoundException(
        `Payment with reference ${reference} not found`,
      );
    }

    const outcome: BillerOutcome =
      rawStatus === 'success' ? 'CONFIRMED' : 'REFUSED';
    const reason =
      rawStatus === 'success'
        ? 'TOPUPNET_CALLBACK_SUCCESS'
        : typeof payload.reason === 'string' && payload.reason.trim()
          ? payload.reason.trim()
          : 'TOPUPNET_CALLBACK_FAILED';

    const result = await this.dataSource.transaction(async (manager) => {
      const applied = await this.applyBillerResultWithManager(manager, {
        reference,
        outcome,
        reason,
        actorUserId: null,
      });

      if (applied.applied) {
        if (outcome === 'CONFIRMED' && applied.payment.state === PaymentState.Completed) {
          await this.settleCompletedPayment(manager, applied.payment);
        }
        if (applied.payment.nextRequeryAt !== null) {
          applied.payment.nextRequeryAt = null;
          await manager.save(Payment, applied.payment);
        }
      } else {
        this.logger.warn(
          `TopUpNet duplicate callback ignored for payment ${reference} in state ${applied.payment.state}`,
        );
        await this.audit.record(manager, {
          actorUserId: null,
          action: 'TOPUPNET_CALLBACK_DUPLICATE',
          entityType: 'Payment',
          entityId: applied.payment.id,
          reason: `duplicate TopUpNet callback ignored for payment ${reference}`,
          details: {
            ...payload,
            reference,
            status: rawStatus,
            state: applied.payment.state,
          },
        });
      }
      return applied;
    });

    await this.paymentAttempts.record({
      paymentId: result.payment.id,
      attemptType: AttemptType.CALLBACK,
      requestPayload: { ...payload },
      responsePayload: {
        applied: result.applied,
        state: result.payment.state,
        duplicate: !result.applied,
      },
      billerErrorCode:
        result.applied && outcome === 'REFUSED' ? reason : null,
      outcome: result.applied
        ? outcome === 'CONFIRMED'
          ? AttemptOutcome.CONFIRMED
          : AttemptOutcome.REFUSED
        : AttemptOutcome.DUPLICATE,
    });

    return { applied: result.applied, reference, state: result.payment.state };
  }

  private async applyBillerResultWithManager(
    manager: EntityManager,
    params: ApplyBillerResultParams,
  ): Promise<ApplyBillerResultResult> {
    const payment = await manager.findOne(Payment, {
      where: { reference: params.reference },
      lock: { mode: 'pessimistic_write' },
    });
    if (!payment) {
      throw new NotFoundException(
        `Payment with reference ${params.reference} not found`,
      );
    }

    const target = handlerFor(payment.state).targetForOutcome(params.outcome);
    if (!target) {
      this.logger.warn(
        `Ignored duplicate or terminal biller result ${params.outcome} for payment ${params.reference} in state ${payment.state}`,
      );
      return { applied: false, payment };
    }

    const updated = await this.applyTransition(manager, payment, target, {
      reason: params.reason,
      actorUserId: params.actorUserId,
    });
    if (params.outcome === 'REFUSED' && target === PaymentState.Failed) {
      const finalPayment = await this.refundRefusedPayment(
        manager,
        updated,
        params,
      );
      return { applied: true, payment: finalPayment };
    }
    return { applied: true, payment: updated };
  }

  /** US-32/HC3: release the held total and move Failed -> Refunded atomically. */
  private async refundRefusedPayment(
    manager: EntityManager,
    payment: Payment,
    params: ApplyBillerResultParams,
  ): Promise<Payment> {
    const released = await this.wallets.release({
      walletId: payment.payerWalletId,
      amount: payment.total,
      paymentId: payment.id,
      transactionId: randomUUID(),
      actorUserId: params.actorUserId ?? payment.initiatedByUserId,
      reason: `release hold after biller refusal: ${params.reason ?? 'biller refused'}`,
      entityManager: manager,
    });
    if (!released) {
      this.logger.warn(
        `Refused payment ${payment.reference} has no hold to release; marking Refunded without wallet movement`,
      );
    }

    return this.applyTransition(manager, payment, PaymentState.Refunded, {
      reason:
        params.reason ??
        (released
          ? 'biller refused; hold released'
          : 'biller refused; no hold to release'),
      actorUserId: params.actorUserId,
    });
  }

  /**
   * US-20: support payment lookup by reference with all events, oldest
   * first. Returns null when the reference is unknown.
   */
  async getPaymentHistoryByReference(
    reference: string,
  ): Promise<{ payment: Payment; events: PaymentEvent[] } | null> {
    const payment = await this.payments.findOne({ where: { reference } });
    if (!payment) return null;
    const events = await this.events.find({
      where: { paymentId: payment.id },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    return { payment, events };
  }

  /**
   * US-30 status read: the requester only ever sees their own payment;
   * a mismatch (or unknown reference) is a 404. Unknown is reported as
   * PROCESSING with a "being processed" message, never as a failure.
   */
  async getPaymentStatusForUser(
    reference: string,
    requesterUserId: string,
  ): Promise<PaymentStatusView> {
    const payment = await this.payments.findOne({ where: { reference } });
    if (!payment || payment.initiatedByUserId !== requesterUserId) {
      throw new NotFoundException('Payment not found');
    }
    return this.toPaymentStatusView(payment);
  }

  private replayOrConflict(
    payment: Payment,
    requestHash: string,
  ): PaymentStatusView {
    if (payment.requestHash !== requestHash) {
      throw new IdempotencyKeyReusedError();
    }
    return this.toPaymentStatusView(payment);
  }

  private toPaymentStatusView(payment: Payment): PaymentStatusView {
    if (payment.state === PaymentState.Unknown) {
      return {
        ...this.toStatusView(payment),
        status: 'PROCESSING',
        message:
          'Your payment is being processed: we have not yet received a final answer from the biller, so the outcome is not known yet.',
      };
    }

    return {
      ...this.toStatusView(payment),
      status: payment.state,
      message: `Payment is in state ${payment.state}.`,
    };
  }

  private toStatusView(payment: Payment): Omit<PaymentStatusView, 'status' | 'message'> {
    return {
      id: payment.id,
      reference: payment.reference,
      state: payment.state,
      amount: payment.amount,
      fee: payment.fee,
      total: payment.total,
      billerServiceId: payment.billerServiceId,
      accountRef: payment.accountRef,
      reason: payment.reason,
      createdAt: payment.createdAt,
      updatedAt: payment.updatedAt,
    };
  }

  private async lockPaymentById(
    manager: EntityManager,
    paymentId: string,
  ): Promise<Payment> {
    const payment = await manager.findOne(Payment, {
      where: { id: paymentId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!payment) {
      throw new NotFoundException(`Payment ${paymentId} not found`);
    }
    return payment;
  }

  private async applyTransition(
    manager: EntityManager,
    payment: Payment,
    to: PaymentState,
    params: { reason?: string; actorUserId?: string | null },
  ): Promise<Payment> {
    const from = payment.state;
    if (!handlerFor(from).allowedTargets().includes(to)) {
      throw new BadRequestException(
        `Invalid transition from ${from} to ${to}: transition not allowed`,
      );
    }

    const reason = params.reason ?? `Payment transition ${from} -> ${to}`;
    payment.state = to;
    payment.reason = reason;
    const saved = await manager.save(payment);

    await manager.save(
      manager.create(PaymentEvent, {
        paymentId: payment.id,
        fromState: from,
        toState: to,
        reason,
      }),
    );

    await this.audit.record(manager, {
      actorUserId: params.actorUserId ?? null,
      action: 'PAYMENT_TRANSITION',
      entityType: 'Payment',
      entityId: payment.id,
      reason,
      details: { fromState: from, toState: to, reference: payment.reference },
    });

    const outboxType = OUTBOX_EVENT_TYPE_BY_STATE[to];
    if (outboxType) {
      const eventId = randomUUID();
      const notificationTarget = await this.wallets.getNotificationTarget(
        saved.initiatedByUserId,
        manager,
      );
      await manager.save(
        manager.create(OutboxEvent, {
          id: eventId,
          eventType: outboxType,
          paymentId: saved.id,
          status: OutboxStatus.PENDING,
          attempts: 0,
          lastError: null,
          publishedAt: null,
          payload: {
            event_id: eventId,
            occurred_at: new Date().toISOString(),
            payment_reference: saved.reference,
            requester_user_id: saved.initiatedByUserId,
            payer_wallet_id: saved.payerWalletId,
            biller_service_id: saved.billerServiceId,
            amount: saved.amount,
            fee: saved.fee,
            total: saved.total,
            state: to,
            reason: saved.reason,
            notification_target: notificationTarget,
          },
        }),
      );
    }

    return saved;
  }
}
