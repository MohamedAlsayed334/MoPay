import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AccountsWalletModule } from './modules/accounts-wallet/accounts-wallet.module';
import { AdminModule } from './modules/admin/admin.module';
import { BillerCatalogModule } from './modules/biller-catalog/biller-catalog.module';
import { BillerIntegrationModule } from './modules/biller-integration/biller-integration.module';
import { FeesModule } from './modules/fees/fees.module';
import { FraudModule } from './modules/fraud/fraud.module';
import { HealthModule } from './modules/health/health.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PaymentProcessingModule } from './modules/payment-processing/payment-processing.module';
import { AuditModule } from './modules/platform/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { PlatformConfigModule } from './modules/platform/config/platform-config.module';
import { DatabaseModule } from './modules/platform/database/database.module';
import { RedisModule } from './modules/platform/redis/redis.module';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module';
import { SupportModule } from './modules/support/support.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    RedisModule,
    AuditModule,
    PlatformConfigModule,
    AuthModule,
    AdminModule,
    HealthModule,
    AccountsWalletModule,
    BillerCatalogModule,
    PaymentProcessingModule,
    BillerIntegrationModule,
    FeesModule,
    FraudModule,
    NotificationsModule,
    ReconciliationModule,
    SupportModule,
  ],
})
export class AppModule {}
