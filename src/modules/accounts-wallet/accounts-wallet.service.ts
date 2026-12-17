import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import { LedgerBucket, LedgerEntry, LedgerEntryType } from './ledger-entry.entity';
import { CARD_CLEARING_SYSTEM_CODE, Wallet, WalletKind } from './wallet.entity';

interface MoneyMovementParams {
  actorUserId?: string | null;
  reason?: string;
}

export interface HoldParams extends MoneyMovementParams {
  walletId: string;
  amount: string;
  paymentId: string;
  transactionId: string;
}

export interface ReleaseParams extends MoneyMovementParams {
  walletId: string;
  amount: string;
  paymentId: string;
  holdTransactionId: string;
  transactionId: string;
}

export interface SettleParams extends MoneyMovementParams {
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

export interface TopUpCardParams extends MoneyMovementParams {
  ownerUserId: string;
  amount: string;
  transactionId?: string;
}

export interface WalletHistoryEntry {
  id: string;
  transactionId: string;
  /** Same value as transactionId; the docs call it the entry reference (US-3). */
  reference: string;
  bucket: string;
  amount: string;
  type: string;
  paymentId: string | null;
  refundId: string | null;
  createdAt: Date;
}

export interface WalletView extends WalletBalance {
  walletId: string;
  currency: string;
  history: WalletHistoryEntry[];
  page: number;
  size: number;
  total: number;
}

@Injectable()
export class AccountsWalletService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Wallet)
    private readonly wallets: Repository<Wallet>,
    @InjectRepository(LedgerEntry)
    private readonly ledger: Repository<LedgerEntry>,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
  ) {}

  /**
   * Creates the single USER wallet for a newly registered customer
   * (US-1) inside the caller's transaction, so the user and wallet
   * rows commit or roll back together. Balance is derived from the
   * ledger (no rows yet = 0.00 EGP).
   */
  async createWalletForUserInTx(manager: EntityManager, ownerUserId: string): Promise<Wallet> {
    const repo = manager.getRepository(Wallet);
    return repo.save(
      repo.create({
        ownerUserId,
        kind: WalletKind.USER,
        systemCode: null,
        currency: 'EGP',
      }),
    );
  }

  async getWalletByOwner(ownerUserId: string): Promise<Wallet> {
    const wallet = await this.wallets.findOne({ where: { ownerUserId } });
    if (!wallet) {
      throw new NotFoundException('Wallet not found');
    }
    return wallet;
  }

  /** Wallet view (US-3): derived available/held balances plus paginated history, newest first. */
  async getWalletView(ownerUserId: string, page = 1, size = 10): Promise<WalletView> {
    const wallet = await this.getWalletByOwner(ownerUserId);
    const safePage = Math.max(1, Math.trunc(page) || 1);
    const safeSize = Math.min(100, Math.max(1, Math.trunc(size) || 10));

    const balance = await this.getBalance(wallet.id);
    const [entries, total] = await this.ledger.findAndCount({
      where: { walletId: wallet.id },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (safePage - 1) * safeSize,
      take: safeSize,
    });

    return {
      walletId: wallet.id,
      currency: wallet.currency,
      available: balance.available,
      held: balance.held,
      history: entries.map((entry) => ({
        id: entry.id,
        transactionId: entry.transactionId,
        reference: entry.transactionId,
        bucket: entry.bucket,
        amount: normalizeMoney(entry.amount),
        type: entry.type,
        paymentId: entry.paymentId,
        refundId: entry.refundId,
        createdAt: entry.createdAt,
      })),
      page: safePage,
      size: safeSize,
      total,
    };
  }

  /**
   * Simulated card top-up (US-4): credits the customer's AVAILABLE
   * bucket with a TOPUP entry and debits the CARD_CLEARING system
   * wallet in the same transaction (double-entry still sums to 0).
   * The simulation always succeeds for a valid positive amount.
   */
  async topUpCard(params: TopUpCardParams): Promise<{ transactionId: string }> {
    const amount = assertPositiveMoney(params.amount);
    const transactionId = params.transactionId ?? randomUUID();

    await this.dataSource.transaction(async (manager) => {
      const wallet = await manager
        .getRepository(Wallet)
        .findOne({ where: { ownerUserId: params.ownerUserId } });
      if (!wallet) {
        throw new NotFoundException('Wallet not found');
      }
      await this.lockWalletRow(manager, wallet.id);

      const clearing = await manager.getRepository(Wallet).findOne({
        where: { systemCode: CARD_CLEARING_SYSTEM_CODE },
      });
      if (!clearing) {
        throw new BadRequestException('Card clearing wallet not seeded');
      }

      await this.insertEntries(manager, [
        {
          transactionId,
          walletId: wallet.id,
          bucket: LedgerBucket.AVAILABLE,
          amount,
          type: LedgerEntryType.TOPUP,
          paymentId: null,
          refundId: null,
        },
        {
          transactionId,
          walletId: clearing.id,
          bucket: LedgerBucket.AVAILABLE,
          amount: negateMoney(amount),
          type: LedgerEntryType.TOPUP,
          paymentId: null,
          refundId: null,
        },
      ]);
      await this.audit.record(manager, {
        actorUserId: params.actorUserId ?? params.ownerUserId,
        action: 'WALLET_TOPUP',
        entityType: 'LedgerEntry',
        entityId: transactionId,
        reason: params.reason ?? 'simulated card top-up (US-4)',
        details: { walletId: wallet.id, amount, source: 'SIMULATED_CARD' },
      });
    });

    return { transactionId };
  }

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
      await this.assertNoDuplicateOperation(manager, params.paymentId, LedgerEntryType.HOLD);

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
      await this.audit.record(manager, {
        actorUserId: params.actorUserId ?? null,
        action: 'WALLET_HOLD',
        entityType: 'LedgerEntry',
        entityId: params.transactionId,
        reason: params.reason ?? 'hold funds before biller call',
        details: { walletId: params.walletId, amount, paymentId: params.paymentId },
      });
    });
  }

  async release(params: ReleaseParams): Promise<void> {
    const amount = assertPositiveMoney(params.amount);

    await this.dataSource.transaction(async (manager) => {
      await this.lockWalletRow(manager, params.walletId);
      await this.assertNoDuplicateOperation(manager, params.paymentId, LedgerEntryType.RELEASE);
      const holdAmount = await this.getPaymentHoldAmountInTx(
        manager,
        params.paymentId,
        params.holdTransactionId,
      );
      if (holdAmount === null || compareMoney(holdAmount, amount) !== 0) {
        throw new BadRequestException('No matching hold for this payment');
      }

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
      await this.audit.record(manager, {
        actorUserId: params.actorUserId ?? null,
        action: 'WALLET_RELEASE',
        entityType: 'LedgerEntry',
        entityId: params.transactionId,
        reason: params.reason ?? 'release failed-payment hold',
        details: { walletId: params.walletId, amount, paymentId: params.paymentId },
      });
    });
  }

  async settle(params: SettleParams): Promise<void> {
    const amount = assertPositiveMoney(params.amount);
    const fee = assertNonNegativeMoney(params.fee);
    const total = addMoney(amount, fee);

    await this.dataSource.transaction(async (manager) => {
      // Lock payer wallet to serialize balance-changing operations.
      await this.lockWalletRow(manager, params.payerWalletId);
      await this.assertNoDuplicateOperation(manager, params.paymentId, LedgerEntryType.SETTLEMENT);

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
      await this.audit.record(manager, {
        actorUserId: params.actorUserId ?? null,
        action: 'WALLET_SETTLE',
        entityType: 'LedgerEntry',
        entityId: params.transactionId,
        reason: params.reason ?? 'settle completed payment',
        details: {
          payerWalletId: params.payerWalletId,
          billerClearingWalletId: params.billerClearingWalletId,
          feeIncomeWalletId: params.feeIncomeWalletId,
          amount,
          fee,
          paymentId: params.paymentId,
        },
      });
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

  private async assertNoDuplicateOperation(
    manager: EntityManager,
    paymentId: string,
    type: LedgerEntryType,
  ): Promise<void> {
    const rows = await manager.query(
      `SELECT 1 FROM ledger_entries WHERE payment_id = $1 AND type = $2 LIMIT 1`,
      [paymentId, type],
    );
    if (rows && rows.length > 0) {
      throw new BadRequestException('Ledger operation already applied to this payment');
    }
  }

  private async getPaymentHoldAmountInTx(
    manager: EntityManager,
    paymentId: string,
    holdTransactionId: string,
  ): Promise<string | null> {
    const rows = await manager.query(
      `SELECT amount FROM ledger_entries
       WHERE payment_id = $1 AND transaction_id = $2 AND type = $3 AND bucket = $4
       LIMIT 1`,
      [paymentId, holdTransactionId, LedgerEntryType.HOLD, LedgerBucket.HELD],
    );
    if (!rows || rows.length === 0) return null;
    return normalizeMoney(String(rows[0].amount));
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
  if (fracPart.length > 2) {
    throw new BadRequestException('Money amounts must have at most 2 decimal places');
  }
  const frac = (fracPart + '00').slice(0, 2);
  const cents = BigInt(whole) * 100n + BigInt(frac);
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

export function negateMoney(value: string): string {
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
