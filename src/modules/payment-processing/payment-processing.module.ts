import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AuthModule } from '../auth/auth.module';
import { BillerCatalogModule } from '../biller-catalog/biller-catalog.module';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import { FeesModule } from '../fees/fees.module';
import { FraudModule } from '../fraud/fraud.module';
import { AuditModule } from '../platform/audit/audit.module';
import { RedisModule } from '../platform/redis/redis.module';
import { Inquiry } from './inquiry.entity';
import { InternalPaymentsController } from './internal-payments.controller';
import { InquiryService } from './inquiries.service';
import { InquiriesController } from './inquiries.controller';
import { OutboxEvent } from './outbox-event.entity';
import { OutboxPublisherService } from './outbox-publisher.service';
import { Payment } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { PaymentFraudHistoryAdapter } from './payment-fraud-history.adapter';
import { PaymentProcessingController } from './payment-processing.controller';
import { PaymentProcessingService, PAYMENT_CLOCK, PAYMENT_REQUERY_CONFIG } from './payment-processing.service';
import { PaymentRequeryPoller } from './payment-requery.poller';
import { TopUpNetCallbackController } from './topupnet-callback.controller';

const DEFAULT_REQUERY_DELAYS_MINUTES = [1, 5, 15];
const DEFAULT_REQUERY_MAX_ATTEMPTS = 3;
const DEFAULT_CALLBACK_TIMEOUT_MINUTES = 30;

function readRequeryConfig(): {
  delaysMinutes: number[];
  maxAttempts: number;
  callbackTimeoutMinutes: number;
} {
  const delays = (process.env.PAYMENT_REQUERY_DELAYS_MINUTES ?? '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0);
  const maxAttempts = Number(process.env.PAYMENT_REQUERY_MAX_ATTEMPTS ?? DEFAULT_REQUERY_MAX_ATTEMPTS);
  const callbackTimeout = Number(
    process.env.TOPUPNET_CALLBACK_TIMEOUT_MINUTES ?? DEFAULT_CALLBACK_TIMEOUT_MINUTES,
  );
  return {
    delaysMinutes: delays.length > 0 ? delays : DEFAULT_REQUERY_DELAYS_MINUTES,
    maxAttempts:
      Number.isInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : DEFAULT_REQUERY_MAX_ATTEMPTS,
    callbackTimeoutMinutes:
      Number.isFinite(callbackTimeout) && callbackTimeout > 0
        ? callbackTimeout
        : DEFAULT_CALLBACK_TIMEOUT_MINUTES,
  };
}

@Module({
  imports: [
    // AuditModule provides AUDIT_PORT (global, but imported here so the
    // AuditPort injection of PaymentProcessingService is explicit).
    AuditModule,
    RedisModule,
    // JwtAuthGuard for the payments and inquiries controllers.
    AuthModule,
    // Resolves the requester's wallet as the payer wallet for pay.
    AccountsWalletModule,
    // Active service lookup + biller code for inquiry/pay.
    BillerCatalogModule,
    // Fee calculation for the inquiry snapshot (US-8/US-16).
    FeesModule,
    // BillerGateway factory (ElectroCo v1) for inquiry/pay.
    BillerIntegrationModule,
    // Fraud rule chain before the hold (one-way: PP calls Fraud Checks).
    FraudModule,
    TypeOrmModule.forFeature([Payment, PaymentEvent, Inquiry, OutboxEvent]),
  ],
  controllers: [
    PaymentProcessingController,
    InquiriesController,
    TopUpNetCallbackController,
    InternalPaymentsController,
  ],
  providers: [
    PaymentProcessingService,
    InquiryService,
    PaymentFraudHistoryAdapter,
    OutboxPublisherService,
    PaymentRequeryPoller,
    { provide: PAYMENT_CLOCK, useValue: { now: () => new Date() } },
    { provide: PAYMENT_REQUERY_CONFIG, useValue: readRequeryConfig() },
  ],
  exports: [PaymentProcessingService, OutboxPublisherService],
})
export class PaymentProcessingModule {}
