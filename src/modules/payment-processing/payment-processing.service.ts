import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import { Payment, PaymentState } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';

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

export interface TransitionParams {
  to: PaymentState;
  reason?: string;
  actorUserId?: string | null;
}

export type BillerOutcome = 'CONFIRMED' | 'REFUSED' | 'TIMEOUT';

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

/** Exactly the 9 allowed transitions (05-state-payment.puml / US-11). */
export const ALLOWED_TRANSITIONS: Record<PaymentState, PaymentState[]> = {
  [PaymentState.Initiated]: [PaymentState.FundsHeld, PaymentState.Rejected],
  [PaymentState.FundsHeld]: [PaymentState.SentToBiller],
  [PaymentState.SentToBiller]: [
    PaymentState.Completed,
    PaymentState.Failed,
    PaymentState.Unknown,
  ],
  [PaymentState.Completed]: [],
  [PaymentState.Failed]: [PaymentState.Refunded],
  [PaymentState.Unknown]: [PaymentState.Completed, PaymentState.Failed],
  [PaymentState.Rejected]: [],
  [PaymentState.Refunded]: [],
};

export const TERMINAL_STATES: PaymentState[] = [
  PaymentState.Completed,
  PaymentState.Rejected,
  PaymentState.Refunded,
];

function moneyToCents(value: string): bigint {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole, fraction = ''] = unsigned.split('.');
  const cents = BigInt(whole || '0') * 100n + BigInt((fraction + '00').slice(0, 2));
  return negative ? -cents : cents;
}

function centsToMoney(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const fraction = String(abs % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

@Injectable()
export class PaymentProcessingService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Payment)
    private readonly payments: Repository<Payment>,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
  ) {}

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
   * locks the payment row; CONFIRMED -> Completed and REFUSED -> Failed from
   * SentToBiller or Unknown, TIMEOUT -> Unknown from SentToBiller.
   * Duplicates, terminal states and already-applied outcomes are no-ops
   * returning { applied: false, payment } with no new PaymentEvent.
   * Unknown reference -> NotFound.
   */
  async applyBillerResult(
    params: ApplyBillerResultParams,
  ): Promise<ApplyBillerResultResult> {
    return this.dataSource.transaction(async (manager) => {
      const payment = await manager.findOne(Payment, {
        where: { reference: params.reference },
        lock: { mode: 'pessimistic_write' },
      });
      if (!payment) {
        throw new NotFoundException(
          `Payment with reference ${params.reference} not found`,
        );
      }

      let target: PaymentState;
      switch (params.outcome) {
        case 'CONFIRMED':
          target = PaymentState.Completed;
          break;
        case 'REFUSED':
          target = PaymentState.Failed;
          break;
        case 'TIMEOUT':
          target = PaymentState.Unknown;
          break;
        default:
          throw new BadRequestException(`Unknown biller outcome: ${params.outcome}`);
      }

      if (!ALLOWED_TRANSITIONS[payment.state].includes(target)) {
        return { applied: false, payment };
      }

      const updated = await this.applyTransition(manager, payment, target, {
        reason: params.reason,
        actorUserId: params.actorUserId,
      });
      return { applied: true, payment: updated };
    });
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
    if (!ALLOWED_TRANSITIONS[from].includes(to)) {
      throw new BadRequestException(
        `Invalid transition from ${from} to ${to}: transition not allowed`,
      );
    }

    payment.state = to;
    if (params.reason !== undefined) {
      payment.reason = params.reason;
    }
    const saved = await manager.save(payment);

    await manager.save(
      manager.create(PaymentEvent, {
        paymentId: payment.id,
        fromState: from,
        toState: to,
        reason: params.reason ?? null,
      }),
    );

    await this.audit.record(manager, {
      actorUserId: params.actorUserId ?? null,
      action: 'PAYMENT_TRANSITION',
      entityType: 'Payment',
      entityId: payment.id,
      reason: params.reason ?? `Payment transition ${from} -> ${to}`,
      details: { fromState: from, toState: to, reference: payment.reference },
    });

    return saved;
  }
}
