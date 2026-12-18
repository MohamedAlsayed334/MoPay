import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { UserRole } from '../auth/user-role.enum';
import { User } from '../auth/user.entity';
import { VerificationLevel } from '../auth/verification-level.enum';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import {
  assertNonNegativeMoney,
  assertPositiveMoney,
  centsToMoney,
  moneyToCents,
  normalizeMoney,
} from '../platform/money/money';
import { isUuid } from '../platform/validation/uuid';
import { LedgerBucket, LedgerEntry, LedgerEntryType } from './ledger-entry.entity';
import { CARD_CLEARING_SYSTEM_CODE, Wallet, WalletKind } from './wallet.entity';

/** Wallet has not enough available funds for the hold (US-31, HC4). */
export class InsufficientFundsError extends BadRequestException {
  readonly code = 'INSUFFICIENT_FUNDS';

  constructor(message = 'Insufficient available funds') {
    super({ code: 'INSUFFICIENT_FUNDS', message });
    this.name = 'InsufficientFundsError';
  }
}

interface MoneyMovementParams {
  actorUserId?: string | null;
  reason?: string;
}

export interface HoldParams extends MoneyMovementParams {
  walletId: string;
  amount: string;
  paymentId: string;
  transactionId: string;
  /** Join the caller's transaction instead of opening a new one. */
  entityManager?: EntityManager;
}

export interface ReleaseParams extends MoneyMovementParams {
  walletId: string;
  amount: string;
  paymentId: string;
  /** When omitted, the payment's HOLD transaction is located in the ledger. */
  holdTransactionId?: string;
  transactionId: string;
  /** Join the caller's transaction instead of opening a new one. */
  entityManager?: EntityManager;
}

export interface SettleParams extends MoneyMovementParams {
  payerWalletId: string;
  billerClearingWalletId: string;
  feeIncomeWalletId: string;
  amount: string;
  fee: string;
  paymentId: string;
  transactionId: string;
  /** Join the caller's transaction instead of opening a new one. */
  entityManager?: EntityManager;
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

export interface RegisterCustomerParams {
  phone: string;
  passwordHash: string;
}

export interface AgentCashTopUpParams extends MoneyMovementParams {
  agentUserId: string;
  customerPhone: string;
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

export interface NotificationTarget {
  phone: string;
}

@Injectable()
export class AccountsWalletService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Wallet)
    private readonly wallets: Repository<Wallet>,
    @InjectRepository(LedgerEntry)
    private readonly ledger: Repository<LedgerEntry>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
  ) {}

  /**
   * US-1 registration write, owned here per ADR-0003 (Accounts &
   * Wallet owns users/wallets and is their sole writer): creates the
   * BASIC CUSTOMER user and their USER wallet (0.00 EGP, derived from
   * an empty ledger) plus the audit row in ONE transaction. Duplicate
   * phone -> 409; the users.phone unique constraint is the race-safe
   * backstop and a failed insert rolls the wallet back with it, so no
   * orphan wallet can survive a lost registration race.
   */
  async registerCustomer(
    params: RegisterCustomerParams,
  ): Promise<{ userId: string; walletId: string }> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const userRepo = manager.getRepository(User);
        const existing = await userRepo.findOne({ where: { phone: params.phone } });
        if (existing) {
          throw new ConflictException('Phone already registered');
        }

        const user = await userRepo.save(
          userRepo.create({
            phone: params.phone,
            passwordHash: params.passwordHash,
            role: UserRole.CUSTOMER,
            verificationLevel: VerificationLevel.BASIC,
          }),
        );
        const wallet = await this.createWalletForUserInTx(manager, user.id);
        await this.audit.record(manager, {
          actorUserId: user.id,
          action: 'USER_REGISTERED',
          entityType: 'User',
          entityId: user.id,
          reason: 'customer registration (US-1)',
          details: {
            phone: params.phone,
            role: UserRole.CUSTOMER,
            verificationLevel: VerificationLevel.BASIC,
            walletId: wallet.id,
          },
        });
        return { userId: user.id, walletId: wallet.id };
      });
    } catch (err) {
      if (err instanceof ConflictException) throw err;
      if (isUniqueViolation(err)) {
        throw new ConflictException('Phone already registered');
      }
      throw err;
    }
  }

  /** US-20: read-only ledger entries for a payment, oldest first. */
  listLedgerEntriesForPayment(paymentId: string): Promise<LedgerEntry[]> {
    return this.ledger.find({
      where: { paymentId },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  /**
   * US-2: admin upgrades a customer to VERIFIED. Accounts & Wallet
   * owns the users table (ADR-0003), so the user row change and its
   * audit row commit in ONE transaction.
   */
  async verifyCustomer(
    userId: string,
    actorUserId: string | null,
  ): Promise<{ userId: string; verificationLevel: VerificationLevel }> {
    if (!isUuid(userId)) {
      throw new NotFoundException('User not found');
    }
    return this.dataSource.transaction(async (manager) => {
      const userRepo = manager.getRepository(User);
      const user = await userRepo.findOne({
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) {
        throw new NotFoundException('User not found');
      }
      if (user.role !== UserRole.CUSTOMER) {
        throw new BadRequestException('Only customers can be verified');
      }
      if (user.verificationLevel === VerificationLevel.VERIFIED) {
        return { userId: user.id, verificationLevel: user.verificationLevel };
      }

      const previousVerificationLevel = user.verificationLevel;
      user.verificationLevel = VerificationLevel.VERIFIED;
      await userRepo.save(user);
      await this.audit.record(manager, {
        actorUserId,
        action: 'USER_VERIFIED',
        entityType: 'User',
        entityId: user.id,
        reason: 'admin upgraded customer to VERIFIED (US-2)',
        details: {
          phone: user.phone,
          previousVerificationLevel,
          verificationLevel: VerificationLevel.VERIFIED,
        },
      });
      return { userId: user.id, verificationLevel: user.verificationLevel };
    });
  }

  /**
   * ADR-0002 / phase2-spec §2: reads contact details at outbox-write time
   * inside the monolith so downstream workers never read users/wallets.
   */
  async getNotificationTarget(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<NotificationTarget | null> {
    if (!isUuid(userId)) {
      return null;
    }
    const repo = entityManager ? entityManager.getRepository(User) : this.users;
    const user = await repo.findOne({ where: { id: userId } });
    if (!user) {
      return null;
    }
    return { phone: user.phone };
  }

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

  /** Payer role/verification for fraud limits (Users are owned here, ADR-0003). */
  async getPayerProfile(
    userId: string,
  ): Promise<{ role: UserRole; verificationLevel: VerificationLevel }> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return { role: user.role, verificationLevel: user.verificationLevel };
  }

  /** Seeded system wallet id (FEE_INCOME, BILLER_CLEARING, CARD_CLEARING). */
  async getSystemWalletId(systemCode: string): Promise<string> {
    const wallet = await this.wallets.findOne({ where: { systemCode } });
    if (!wallet) {
      throw new NotFoundException(`System wallet ${systemCode} not found`);
    }
    return wallet.id;
  }

  /**
   * Wallet view (US-3): derived available/held balances plus paginated
   * history, newest first. Both reads run in one REPEATABLE READ
   * transaction so a concurrent top-up/hold cannot make the balances
   * and the history disagree (snapshot skew).
   */
  async getWalletView(ownerUserId: string, page = 1, size = 10): Promise<WalletView> {
    const wallet = await this.getWalletByOwner(ownerUserId);
    const safePage = Math.max(1, Math.trunc(page) || 1);
    const safeSize = Math.min(100, Math.max(1, Math.trunc(size) || 10));

    return this.dataSource.transaction(
      'REPEATABLE READ',
      async (manager) => {
        const available = await this.getAvailableBalanceInTx(manager, wallet.id);
        const held = await this.getHeldBalanceInTx(manager, wallet.id);
        const [entries, total] = await manager.getRepository(LedgerEntry).findAndCount({
          where: { walletId: wallet.id },
          order: { createdAt: 'DESC', id: 'DESC' },
          skip: (safePage - 1) * safeSize,
          take: safeSize,
        });

        return {
          walletId: wallet.id,
          currency: wallet.currency,
          available,
          held,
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
      },
    );
  }

  /**
   * Agent cash top-up (US-4): the agent hands over cash and their
   * float is debited while the customer is credited, in ONE
   * transaction (balanced TOPUP pair). Both wallet rows are locked
   * in id order so concurrent agent/customer operations cannot
   * deadlock or race the float check.
   */
  async topUpAgentCash(params: AgentCashTopUpParams): Promise<{
    transactionId: string;
    customerUserId: string;
    customerWalletId: string;
  }> {
    const amount = assertPositiveMoney(params.amount);
    const transactionId = params.transactionId ?? randomUUID();

    const customer = await this.users.findOne({ where: { phone: params.customerPhone } });
    if (!customer) {
      throw new NotFoundException('Customer not found');
    }
    if (customer.id === params.agentUserId) {
      throw new BadRequestException('Agent cannot top up their own wallet with cash');
    }

    let customerWalletId = '';
    await this.dataSource.transaction(async (manager) => {
      const walletRepo = manager.getRepository(Wallet);
      const agentWallet = await walletRepo.findOne({
        where: { ownerUserId: params.agentUserId },
      });
      const customerWallet = await walletRepo.findOne({
        where: { ownerUserId: customer.id },
      });
      if (!agentWallet || !customerWallet) {
        throw new NotFoundException('Wallet not found');
      }
      customerWalletId = customerWallet.id;

      for (const walletId of [agentWallet.id, customerWallet.id].sort()) {
        await this.lockWalletRow(manager, walletId);
      }

      const agentAvailable = await this.getAvailableBalanceInTx(manager, agentWallet.id);
      if (compareMoney(agentAvailable, amount) < 0) {
        throw new BadRequestException('Insufficient agent float');
      }

      await this.insertEntries(manager, [
        {
          transactionId,
          walletId: agentWallet.id,
          bucket: LedgerBucket.AVAILABLE,
          amount: negateMoney(amount),
          type: LedgerEntryType.TOPUP,
          paymentId: null,
          refundId: null,
        },
        {
          transactionId,
          walletId: customerWallet.id,
          bucket: LedgerBucket.AVAILABLE,
          amount,
          type: LedgerEntryType.TOPUP,
          paymentId: null,
          refundId: null,
        },
      ]);
      await this.audit.record(manager, {
        actorUserId: params.agentUserId,
        action: 'WALLET_TOPUP_AGENT_CASH',
        entityType: 'LedgerEntry',
        entityId: transactionId,
        reason: params.reason ?? 'agent cash top-up (US-4)',
        details: {
          agentWalletId: agentWallet.id,
          customerWalletId: customerWallet.id,
          amount,
          source: 'AGENT_CASH',
        },
      });
    });

    return {
      transactionId,
      customerUserId: customer.id,
      customerWalletId,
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
    assertPositiveMoney(params.amount);
    if (params.entityManager) {
      await this.applyHold(params.entityManager, params);
      return;
    }
    await this.dataSource.transaction((manager) => this.applyHold(manager, params));
  }

  private async applyHold(manager: EntityManager, params: HoldParams): Promise<void> {
    const amount = assertPositiveMoney(params.amount);
    await this.lockWalletRow(manager, params.walletId);
    await this.assertNoDuplicateOperation(manager, params.paymentId, LedgerEntryType.HOLD);

    const available = await this.getAvailableBalanceInTx(manager, params.walletId);
    if (compareMoney(available, amount) < 0) {
      throw new InsufficientFundsError();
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
  }

  /** Returns true when a hold was released; false when the payment has no hold. */
  async release(params: ReleaseParams): Promise<boolean> {
    if (params.entityManager) {
      return this.applyRelease(params.entityManager, params);
    }
    return this.dataSource.transaction((manager) =>
      this.applyRelease(manager, params),
    );
  }

  private async applyRelease(
    manager: EntityManager,
    params: ReleaseParams,
  ): Promise<boolean> {
    const amount = assertPositiveMoney(params.amount);

    await this.assertNoDuplicateOperation(manager, params.paymentId, LedgerEntryType.RELEASE);
    const holdTransactionId =
      params.holdTransactionId ??
      (await this.findPaymentHoldTransactionIdInTx(manager, params.paymentId));
    if (!holdTransactionId) return false;

    await this.lockWalletRow(manager, params.walletId);
    const holdAmount = await this.getPaymentHoldAmountInTx(
      manager,
      params.paymentId,
      holdTransactionId,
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
    return true;
  }

  private async findPaymentHoldTransactionIdInTx(
    manager: EntityManager,
    paymentId: string,
  ): Promise<string | null> {
    const rows = await manager.query(
      `SELECT transaction_id FROM ledger_entries
       WHERE payment_id = $1 AND type = $2 AND bucket = $3
       ORDER BY created_at ASC LIMIT 1`,
      [paymentId, LedgerEntryType.HOLD, LedgerBucket.HELD],
    );
    return rows?.[0]?.transaction_id ?? null;
  }

  async settle(params: SettleParams): Promise<void> {
    if (params.entityManager) {
      await this.applySettle(params.entityManager, params);
      return;
    }
    await this.dataSource.transaction((manager) => this.applySettle(manager, params));
  }

  private async applySettle(manager: EntityManager, params: SettleParams): Promise<void> {
    const amount = assertPositiveMoney(params.amount);
    const fee = assertNonNegativeMoney(params.fee);
    const total = addMoney(amount, fee);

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

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  if (code === '23505') return true;
  const driverError = (err as { driverError?: { code?: string } })?.driverError;
  if (driverError?.code === '23505') return true;
  return /duplicate key|unique/i.test(String((err as Error)?.message ?? err));
}

export { normalizeMoney };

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
