import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { LedgerBucket, LedgerEntry, LedgerEntryType } from './ledger-entry.entity';
import { Wallet } from './wallet.entity';

export interface HoldParams {
  walletId: string;
  amount: string;
  paymentId: string;
  transactionId: string;
}

export interface ReleaseParams {
  walletId: string;
  amount: string;
  paymentId: string;
  transactionId: string;
}

export interface SettleParams {
  payerWalletId: string;
  billerClearingWalletId: string;
  feeIncomeWalletId: string;
  amount: string;
  fee: string;
  paymentId: string;
  transactionId: string;
}

export interface WalletBalance {
  available: string;
  held: string;
}

@Injectable()
export class AccountsWalletService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Wallet)
    private readonly wallets: Repository<Wallet>,
    @InjectRepository(LedgerEntry)
    private readonly ledger: Repository<LedgerEntry>,
  ) {}

  async getBalance(walletId: string): Promise<WalletBalance> {
    const rows = await this.ledger
      .createQueryBuilder('entry')
      .select('entry.bucket', 'bucket')
      .addSelect('COALESCE(SUM(entry.amount), 0)', 'sum')
      .where('entry.wallet_id = :walletId', { walletId })
      .groupBy('entry.bucket')
      .getRawMany<{ bucket: string; sum: string }>();

    let available = '0.00';
    let held = '0.00';
    for (const row of rows) {
      if (row.bucket === LedgerBucket.AVAILABLE) available = normalizeMoney(row.sum);
      if (row.bucket === LedgerBucket.HELD) held = normalizeMoney(row.sum);
    }
    return { available, held };
  }

  async hold(params: HoldParams): Promise<void> {
    const amount = assertPositiveMoney(params.amount);

    await this.dataSource.transaction(async (manager) => {
      await this.lockWalletRow(manager, params.walletId);

      const available = await this.getAvailableBalanceInTx(manager, params.walletId);
      if (compareMoney(available, amount) < 0) {
        throw new BadRequestException('Insufficient available funds');
      }

      await this.insertEntries(manager, [
        {
          transactionId: params.transactionId,
          walletId: params.walletId,
          bucket: LedgerBucket.AVAILABLE,
          amount: negateMoney(amount),
          type: LedgerEntryType.HOLD,
          paymentId: params.paymentId,
          refundId: null,
        },
        {
          transactionId: params.transactionId,
          walletId: params.walletId,
          bucket: LedgerBucket.HELD,
          amount: amount,
          type: LedgerEntryType.HOLD,
          paymentId: params.paymentId,
          refundId: null,
        },
      ]);
    });
  }

  async release(params: ReleaseParams): Promise<void> {
    const amount = assertPositiveMoney(params.amount);

    await this.dataSource.transaction(async (manager) => {
      await this.lockWalletRow(manager, params.walletId);

      const held = await this.getHeldBalanceInTx(manager, params.walletId);
      if (compareMoney(held, amount) < 0) {
        throw new BadRequestException('Insufficient held funds');
      }

      await this.insertEntries(manager, [
        {
          transactionId: params.transactionId,
          walletId: params.walletId,
          bucket: LedgerBucket.HELD,
          amount: negateMoney(amount),
          type: LedgerEntryType.RELEASE,
          paymentId: params.paymentId,
          refundId: null,
        },
        {
          transactionId: params.transactionId,
          walletId: params.walletId,
          bucket: LedgerBucket.AVAILABLE,
          amount: amount,
          type: LedgerEntryType.RELEASE,
          paymentId: params.paymentId,
          refundId: null,
        },
      ]);
    });
  }

  async settle(params: SettleParams): Promise<void> {
    const amount = assertPositiveMoney(params.amount);
    const fee = assertNonNegativeMoney(params.fee);
    const total = addMoney(amount, fee);

    await this.dataSource.transaction(async (manager) => {
      // Lock payer wallet to serialize balance-changing operations.
      await this.lockWalletRow(manager, params.payerWalletId);

      const held = await this.getHeldBalanceInTx(manager, params.payerWalletId);
      if (compareMoney(held, total) < 0) {
        throw new BadRequestException('Insufficient held funds');
      }

      const entries: Array<Omit<LedgerEntry, 'id' | 'createdAt' | 'wallet'>> = [
        {
          transactionId: params.transactionId,
          walletId: params.payerWalletId,
          bucket: LedgerBucket.HELD,
          amount: negateMoney(total),
          type: LedgerEntryType.SETTLEMENT,
          paymentId: params.paymentId,
          refundId: null,
        },
        {
          transactionId: params.transactionId,
          walletId: params.billerClearingWalletId,
          bucket: LedgerBucket.AVAILABLE,
          amount: amount,
          type: LedgerEntryType.SETTLEMENT,
          paymentId: params.paymentId,
          refundId: null,
        },
      ];

      if (compareMoney(fee, '0.00') > 0) {
        entries.push({
          transactionId: params.transactionId,
          walletId: params.feeIncomeWalletId,
          bucket: LedgerBucket.AVAILABLE,
          amount: fee,
          type: LedgerEntryType.SETTLEMENT,
          paymentId: params.paymentId,
          refundId: null,
        });
      }

      await this.insertEntries(manager, entries);
    });
  }

  private async lockWalletRow(manager: EntityManager, walletId: string): Promise<void> {
    const rows = await manager.query('SELECT id FROM wallets WHERE id = $1 FOR UPDATE', [walletId]);
    if (!rows || rows.length === 0) {
      throw new BadRequestException('Wallet not found');
    }
  }

  private async getAvailableBalanceInTx(manager: EntityManager, walletId: string): Promise<string> {
    return this.getBucketBalanceInTx(manager, walletId, LedgerBucket.AVAILABLE);
  }

  private async getHeldBalanceInTx(manager: EntityManager, walletId: string): Promise<string> {
    return this.getBucketBalanceInTx(manager, walletId, LedgerBucket.HELD);
  }

  private async getBucketBalanceInTx(
    manager: EntityManager,
    walletId: string,
    bucket: LedgerBucket,
  ): Promise<string> {
    const rows = await manager.query(
      `SELECT COALESCE(SUM(amount), 0) AS sum FROM ledger_entries WHERE wallet_id = $1 AND bucket = $2`,
      [walletId, bucket],
    );
    return normalizeMoney(String(rows[0]?.sum ?? '0'));
  }

  private async insertEntries(
    manager: EntityManager,
    entries: Array<Omit<LedgerEntry, 'id' | 'createdAt' | 'wallet'>>,
  ): Promise<void> {
    // Guard the double-entry invariant inside the same transaction.
    const sum = entries.reduce((acc, e) => acc + moneyToCents(e.amount), 0n);
    if (sum !== 0n) {
      throw new BadRequestException('Ledger entries must sum to 0');
    }

    const repo = manager.getRepository(LedgerEntry);
    await repo.insert(entries);
  }
}

function moneyToCents(value: string): bigint {
  const raw = String(value).trim();
  const negative = raw.startsWith('-');
  const abs = negative ? raw.slice(1) : raw;
  const [wholePart, fracPart = ''] = abs.split('.');
  const whole = wholePart === '' ? '0' : wholePart;
  if (!/^\d+$/.test(whole) || (fracPart !== '' && !/^\d+$/.test(fracPart))) {
    throw new BadRequestException('Invalid money amount');
  }
  const frac = (fracPart + '00').slice(0, 2);
  // Round half-up based on third decimal digit when present.
  const third = fracPart.length >= 3 ? fracPart[2] : '0';
  let cents = BigInt(whole) * 100n + BigInt(frac);
  if (third >= '5') {
    cents = cents + 1n;
  }
  return negative ? -cents : cents;
}

function centsToMoney(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function normalizeMoney(value: string): string {
  return centsToMoney(moneyToCents(String(value).trim()));
}

function assertPositiveMoney(value: string): string {
  const normalized = normalizeMoney(value);
  if (moneyToCents(normalized) <= 0n) {
    throw new BadRequestException('Amount must be positive');
  }
  return normalized;
}

function assertNonNegativeMoney(value: string): string {
  const normalized = normalizeMoney(value);
  if (moneyToCents(normalized) < 0n) {
    throw new BadRequestException('Amount must not be negative');
  }
  return normalized;
}

function negateMoney(value: string): string {
  return centsToMoney(-moneyToCents(value));
}

function addMoney(a: string, b: string): string {
  return centsToMoney(moneyToCents(a) + moneyToCents(b));
}

function compareMoney(a: string, b: string): number {
  const diff = moneyToCents(a) - moneyToCents(b);
  if (diff === 0n) return 0;
  return diff > 0n ? 1 : -1;
}
