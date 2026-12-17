import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillerGatewayFactory } from './biller-gateway.factory';
import { PaymentAttempt } from './payment-attempt.entity';
import { PaymentAttemptService } from './payment-attempt.service';

@Module({
  imports: [ConfigModule, TypeOrmModule.forFeature([PaymentAttempt])],
  providers: [
    PaymentAttemptService,
    {
      provide: BillerGatewayFactory,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new BillerGatewayFactory({
          electrocoBaseUrl:
            config.get<string>('ELECTROCO_BASE_URL') ?? 'http://localhost:4000',
          electrocoTimeoutMs: Number(
            config.get<string>('ELECTROCO_TIMEOUT_MS') ?? 10000,
          ),
          electrocoApiVersion:
            config.get<string>('ELECTROCO_API_VERSION') ?? 'v1',
        }),
    },
  ],
  exports: [BillerGatewayFactory, PaymentAttemptService],
})
export class BillerIntegrationModule {}
