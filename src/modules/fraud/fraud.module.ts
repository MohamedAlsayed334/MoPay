import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AuthModule } from '../auth/auth.module';
import { AuditModule } from '../platform/audit/audit.module';
import { PlatformConfigModule } from '../platform/config/platform-config.module';
import { AccountBlock } from './account-block.entity';
import { FraudController } from './fraud.controller';
import { FraudService } from './fraud.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([AccountBlock]),
    // JwtAuthGuard + RolesGuard for the support block/unblock endpoints.
    AuthModule,
    AuditModule,
    PlatformConfigModule,
    // getPayerProfile validates that the account exists (users owned by AW).
    AccountsWalletModule,
  ],
  controllers: [FraudController],
  providers: [FraudService],
  exports: [FraudService],
})
export class FraudModule {}
