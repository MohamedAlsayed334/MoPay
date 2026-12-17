import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { PaymentProcessingModule } from '../payment-processing/payment-processing.module';
import { AuditModule } from '../platform/audit/audit.module';
import { AccountBlock } from './account-block.entity';
import { FraudController } from './fraud.controller';
import { FraudService } from './fraud.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([AccountBlock]),
    // JwtAuthGuard + RolesGuard for the support block/unblock endpoints.
    AuthModule,
    AuditModule,
    // Supplies FRAUD_HISTORY_PORT (payments history owned by Payment Processing).
    forwardRef(() => PaymentProcessingModule),
  ],
  controllers: [FraudController],
  providers: [FraudService],
  exports: [FraudService],
})
export class FraudModule {}
