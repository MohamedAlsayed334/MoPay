import { BadRequestException } from '@nestjs/common';
import { PaymentState } from './payment.entity';

export type BillerOutcome = 'CONFIRMED' | 'REFUSED' | 'TIMEOUT';

const BILLER_OUTCOME_TARGET: Record<BillerOutcome, PaymentState> = {
  CONFIRMED: PaymentState.Completed,
  REFUSED: PaymentState.Failed,
  TIMEOUT: PaymentState.Unknown,
};

/**
 * State pattern: each payment state owns its legal outgoing transitions.
 * The service only asks the current state what may happen next; it does not
 * keep a second transition table in sync with the classes.
 */
export interface PaymentStateHandler {
  readonly state: PaymentState;
  allowedTargets(): readonly PaymentState[];
  /** Target for a biller outcome, or null when the outcome is a no-op. */
  targetForOutcome(outcome: BillerOutcome): PaymentState | null;
}

abstract class BasePaymentState implements PaymentStateHandler {
  protected constructor(
    readonly state: PaymentState,
    private readonly targets: readonly PaymentState[],
  ) {}

  allowedTargets(): readonly PaymentState[] {
    return this.targets;
  }

  targetForOutcome(outcome: BillerOutcome): PaymentState | null {
    const target = BILLER_OUTCOME_TARGET[outcome];
    if (!target) {
      throw new BadRequestException(`Unknown biller outcome: ${outcome}`);
    }
    return this.targets.includes(target) ? target : null;
  }
}

export class InitiatedState extends BasePaymentState {
  constructor() {
    super(PaymentState.Initiated, [
      PaymentState.FundsHeld,
      PaymentState.Rejected,
    ]);
  }
}

export class FundsHeldState extends BasePaymentState {
  constructor() {
    super(PaymentState.FundsHeld, [PaymentState.SentToBiller]);
  }
}

export class SentToBillerState extends BasePaymentState {
  constructor() {
    super(PaymentState.SentToBiller, [
      PaymentState.Completed,
      PaymentState.Failed,
      PaymentState.Unknown,
    ]);
  }
}

export class UnknownState extends BasePaymentState {
  constructor() {
    super(PaymentState.Unknown, [PaymentState.Completed, PaymentState.Failed]);
  }
}

export class FailedState extends BasePaymentState {
  constructor() {
    super(PaymentState.Failed, [PaymentState.Refunded]);
  }
}

export class CompletedState extends BasePaymentState {
  constructor() {
    super(PaymentState.Completed, []);
  }
}

export class RejectedState extends BasePaymentState {
  constructor() {
    super(PaymentState.Rejected, []);
  }
}

export class RefundedState extends BasePaymentState {
  constructor() {
    super(PaymentState.Refunded, []);
  }
}

const HANDLERS: Record<PaymentState, PaymentStateHandler> = Object.freeze({
  [PaymentState.Initiated]: new InitiatedState(),
  [PaymentState.FundsHeld]: new FundsHeldState(),
  [PaymentState.SentToBiller]: new SentToBillerState(),
  [PaymentState.Completed]: new CompletedState(),
  [PaymentState.Failed]: new FailedState(),
  [PaymentState.Unknown]: new UnknownState(),
  [PaymentState.Rejected]: new RejectedState(),
  [PaymentState.Refunded]: new RefundedState(),
});

export function handlerFor(state: PaymentState): PaymentStateHandler {
  const handler = HANDLERS[state];
  if (!handler) {
    throw new BadRequestException(`Unknown payment state: ${state}`);
  }
  return handler;
}
