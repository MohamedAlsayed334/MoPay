import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { BillerGatewayFactory } from './biller-gateway.factory';

@Module({
  imports: [ConfigModule],
  providers: [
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
  exports: [BillerGatewayFactory],
})
export class BillerIntegrationModule {}
