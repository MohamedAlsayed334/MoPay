import { Module } from '@nestjs/common';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AuthModule } from '../auth/auth.module';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module';
import { AuditModule } from '../platform/audit/audit.module';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

@Module({
  imports: [
    AuditModule,
    AuthModule,
    AccountsWalletModule,
    PaymentProcessingModule,
    BillerIntegrationModule,
  ],
  controllers: [SupportController],
  providers: [SupportService],
})
export class SupportModule {}
