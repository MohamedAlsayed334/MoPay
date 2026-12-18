import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillerGatewayFactory } from './biller-gateway.factory';
import { PaymentAttempt } from './payment-attempt.entity';
import { SettlementPort, SettlementRecord } from './settlement.port';

@Injectable()
export class BillerIntegrationService implements SettlementPort {
  constructor(
    @InjectRepository(PaymentAttempt)
    private readonly attempts: Repository<PaymentAttempt>,
    private readonly gateways: BillerGatewayFactory,
  ) {}

  /** US-20: biller exchanges for a payment, oldest first. */
  listAttemptsForPayment(paymentId: string): Promise<PaymentAttempt[]> {
    return this.attempts.find({
      where: { paymentId },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  /**
   * US-26: fetch one business date's settlement file and return normalised
   * records. The biller adapter owns the wire format (e.g. CSV parsing).
   */
  async fetchSettlement(
    date: string,
    billerCode = 'ELECTROCO',
  ): Promise<SettlementRecord[]> {
    const gateway = this.gateways.forBiller(billerCode);
    if (typeof gateway.fetchSettlement !== 'function') {
      throw new BadRequestException(
        `Biller ${billerCode} does not provide a settlement file`,
      );
    }
    return gateway.fetchSettlement(date);
  }
}
