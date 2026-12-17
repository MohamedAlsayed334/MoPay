import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountsWalletService } from './accounts-wallet.service';
import { LedgerEntry } from './ledger-entry.entity';
import { Wallet } from './wallet.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Wallet, LedgerEntry])],
  providers: [AccountsWalletService],
  exports: [AccountsWalletService, TypeOrmModule],
})
export class AccountsWalletModule {}
