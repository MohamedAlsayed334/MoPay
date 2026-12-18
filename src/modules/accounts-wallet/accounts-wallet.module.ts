import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AuditModule } from '../platform/audit/audit.module';
import { User } from '../auth/user.entity';
import { AccountsWalletService } from './accounts-wallet.service';
import { LedgerEntry } from './ledger-entry.entity';
import { Refund } from './refund.entity';
import { REFUND_PORT } from './refund.port';
import { RefundsService } from './refunds.service';
import { Wallet } from './wallet.entity';
import { WalletController } from './wallet.controller';

@Module({
  imports: [
    AuditModule,
    TypeOrmModule.forFeature([Wallet, LedgerEntry, User, Refund]),
    // WalletController needs the JWT/role guards from AuthModule;
    // AuthModule imports this module for registration's wallet
    // creation, hence forwardRef on both sides.
    forwardRef(() => AuthModule),
  ],
  controllers: [WalletController],
  providers: [
    AccountsWalletService,
    RefundsService,
    { provide: REFUND_PORT, useExisting: RefundsService },
  ],
  exports: [AccountsWalletService, RefundsService, REFUND_PORT],
})
export class AccountsWalletModule {}
