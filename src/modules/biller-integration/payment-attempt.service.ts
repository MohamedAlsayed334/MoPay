import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  AttemptOutcome,
  AttemptType,
  PaymentAttempt,
} from './payment-attempt.entity';

export interface RecordPaymentAttemptParams {
  paymentId: string;
  attemptType: AttemptType;
  requestPayload?: Record<string, unknown> | null;
  responsePayload?: Record<string, unknown> | null;
  billerErrorCode?: string | null;
  outcome: AttemptOutcome;
  durationMs?: number | null;
}

/** Port over `payment_attempts` for the Biller Integration module. */
@Injectable()
export class PaymentAttemptService {
  constructor(
    @InjectRepository(PaymentAttempt)
    private readonly attempts: Repository<PaymentAttempt>,
  ) {}

  async record(params: RecordPaymentAttemptParams): Promise<PaymentAttempt> {
    return this.attempts.save(
      this.attempts.create({
        paymentId: params.paymentId,
        attemptType: params.attemptType,
        requestPayload: params.requestPayload ?? null,
        responsePayload: params.responsePayload ?? null,
        billerErrorCode: params.billerErrorCode ?? null,
        outcome: params.outcome,
        durationMs: params.durationMs ?? null,
      }),
    );
  }
}
