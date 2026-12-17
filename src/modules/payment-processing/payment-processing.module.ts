import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AuthModule } from '../auth/auth.module';
import { BillerCatalogModule } from '../biller-catalog/biller-catalog.module';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import { FeesModule } from '../fees/fees.module';
import { FraudModule } from '../fraud/fraud.module';
import { FRAUD_HISTORY_PORT } from '../fraud/fraud-history.port';
import { AuditModule } from '../platform/audit/audit.module';
import { Inquiry } from './inquiry.entity';
import { InquiryService } from './inquiries.service';
import { InquiriesController } from './inquiries.controller';
import { Payment } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { PaymentFraudHistoryAdapter } from './payment-fraud-history.adapter';
import { PaymentProcessingController } from './payment-processing.controller';
import { PaymentProcessingService } from './payment-processing.service';

@Module({
  imports: [
    // AuditModule provides AUDIT_PORT (global, but imported here so the
    // AuditPort injection of PaymentProcessingService is explicit).
    AuditModule,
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
    // Fraud rule chain before the hold; circular because Fraud Checks reads
    // payment history through FRAUD_HISTORY_PORT (implemented below).
    forwardRef(() => FraudModule),
    TypeOrmModule.forFeature([Payment, PaymentEvent, Inquiry]),
  ],
  controllers: [PaymentProcessingController, InquiriesController],
  providers: [
    PaymentProcessingService,
    InquiryService,
    PaymentFraudHistoryAdapter,
    { provide: FRAUD_HISTORY_PORT, useExisting: PaymentFraudHistoryAdapter },
  ],
  exports: [PaymentProcessingService, FRAUD_HISTORY_PORT],
})
export class PaymentProcessingModule {}
