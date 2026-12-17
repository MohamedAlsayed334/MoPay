import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AuthModule } from '../auth/auth.module';
import { AuditModule } from '../platform/audit/audit.module';
import { Payment } from './payment.entity';
import { PaymentEvent } from './payment-event.entity';
import { OutboxEvent } from './outbox-event.entity';
import { PaymentProcessingController } from './payment-processing.controller';
import { PaymentProcessingService } from './payment-processing.service';

@Module({
  imports: [
    // AuditModule provides AUDIT_PORT (global, but imported here so the
    // AuditPort injection of PaymentProcessingService is explicit).
    AuditModule,
    // JwtAuthGuard for the payments controller.
    AuthModule,
    // Resolves the requester's wallet as the payer wallet for pay.
    AccountsWalletModule,
    TypeOrmModule.forFeature([Payment, PaymentEvent, OutboxEvent]),
  ],
  controllers: [PaymentProcessingController],
  providers: [PaymentProcessingService],
  exports: [PaymentProcessingService],
})
export class PaymentProcessingModule {}
