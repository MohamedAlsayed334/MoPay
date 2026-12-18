import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PaymentAttempt } from './payment-attempt.entity';

@Injectable()
export class BillerIntegrationService {
  constructor(
    @InjectRepository(PaymentAttempt)
    private readonly attempts: Repository<PaymentAttempt>,
  ) {}

  /** US-20: biller exchanges for a payment, oldest first. */
  listAttemptsForPayment(paymentId: string): Promise<PaymentAttempt[]> {
    return this.attempts.find({
      where: { paymentId },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }
}
