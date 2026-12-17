import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillerIntegrationService } from './biller-integration.service';
import { PaymentAttempt } from './payment-attempt.entity';

@Module({
  imports: [TypeOrmModule.forFeature([PaymentAttempt])],
  providers: [BillerIntegrationService],
  exports: [BillerIntegrationService],
})
export class BillerIntegrationModule {}
