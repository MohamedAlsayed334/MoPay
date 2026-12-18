import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillerGatewayFactory } from './biller-gateway.factory';
import { BillerIntegrationService } from './biller-integration.service';
import { PaymentAttempt } from './payment-attempt.entity';
import { PaymentAttemptService } from './payment-attempt.service';
import { SETTLEMENT_PORT } from './settlement.port';

@Module({
  imports: [ConfigModule, TypeOrmModule.forFeature([PaymentAttempt])],
  providers: [
    BillerIntegrationService,
    PaymentAttemptService,
    { provide: SETTLEMENT_PORT, useExisting: BillerIntegrationService },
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
          electrocoHmacSecret:
            config.get<string>('ELECTROCO_HMAC_SECRET') ??
            'dev-electroco-secret',
          aquacoBaseUrl:
            config.get<string>('AQUACO_BASE_URL') ?? 'http://localhost:4000',
          aquacoTimeoutMs: Number(
            config.get<string>('AQUACO_TIMEOUT_MS') ?? 10000,
          ),
          topupnetBaseUrl:
            config.get<string>('TOPUPNET_BASE_URL') ?? 'http://localhost:4000',
          topupnetTimeoutMs: Number(
            config.get<string>('TOPUPNET_TIMEOUT_MS') ?? 10000,
          ),
          topupnetCallbackUrl:
            config.get<string>('TOPUPNET_CALLBACK_URL') ??
            'http://localhost:3000/callbacks/topupnet',
        }),
    },
  ],
  exports: [
    BillerIntegrationService,
    BillerGatewayFactory,
    PaymentAttemptService,
    SETTLEMENT_PORT,
  ],
})
export class BillerIntegrationModule {}
