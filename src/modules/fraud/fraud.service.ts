import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { UserRole } from '../auth/user-role.enum';
import { VerificationLevel } from '../auth/verification-level.enum';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import { CONFIG_PORT, ConfigPort } from '../platform/config/config.port';
import { moneyToCents } from '../platform/money/money';
import { AccountBlock, BlockType } from './account-block.entity';
import { startOfCairoDay } from './cairo-time';
import { FraudHistoryPort } from './fraud-history.port';
import {
  FraudCheckParams,
  FraudDecision,
  FraudLimits,
  FraudRuleContext,
} from './fraud.types';
import { FraudRule } from './rules/fraud-rule';
import { buildFraudChain } from './rules/fraud-rule-chain';

export interface SupportBlockParams {
  userId: string;
  actorUserId: string;
  reason?: string;
}

const CONFIG_DEFAULTS: Record<string, string> = {
  daily_limit_basic: '5000',
  daily_limit_verified: '30000',
  daily_limit_agent: '30000',
  min_amount: '5',
  max_amount: '10000',
  velocity_max_attempts: '5',
  velocity_window_seconds: '60',
  velocity_block_seconds: '600',
  velocity_max_attempts_agent: '0',
};

const MAX_REASON_LENGTH = 120;

@Injectable()
export class FraudService {
  private readonly chain: FraudRule;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(CONFIG_PORT)
    private readonly config: ConfigPort,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
    private readonly wallets: AccountsWalletService,
  ) {
    this.chain = buildFraudChain();
  }

  /**
   * Evaluates the fraud rules for one payment by running the Chain of
   * Responsibility (blocked account, amount range, daily limit, velocity).
   * The required facts are gathered once, then each pure rule decides
   * whether to reject or pass to the next. A velocity rejection stores an
   * AUTO block in the same transaction. Runs inside the caller's
   * transaction when a manager is given, so block + rejection commit
   * together.
   */
  async evaluatePayment(
    params: FraudCheckParams,
    history: FraudHistoryPort,
    manager?: EntityManager,
  ): Promise<FraudDecision> {
    const now = new Date();
    if (manager) {
      return this.evaluateWithManager(manager, params, history, now);
    }
    return this.dataSource.transaction((tx) =>
      this.evaluateWithManager(tx, params, history, now),
    );
  }

  private async evaluateWithManager(
    manager: EntityManager,
    params: FraudCheckParams,
    history: FraudHistoryPort,
    now: Date,
  ): Promise<FraudDecision> {
    const limits = await this.resolveLimits(params, manager);
    const activeBlock = await this.findActiveBlock(manager, params.userId, now);
    // D-2: daily totals reset at midnight Africa/Cairo; D-1 counts only
    // in-flight and completed payments (the history port filters states).
    const usedToday = await history.dailyBillTotal(
      params.userId,
      startOfCairoDay(now),
      manager,
    );
    // D-4: every new attempt counts, including rejected ones; replays with
    // the same idempotency key never create a payment row, and the current
    // payment is excluded from the count.
    const priorAttempts =
      limits.velocityMaxAttempts > 0
        ? await history.countAttemptsSince(
            params.userId,
            new Date(now.getTime() - limits.velocityWindowSeconds * 1000),
            params.paymentId,
            manager,
          )
        : 0;

    const context: FraudRuleContext = {
      amountCents: moneyToCents(params.amount),
      hasActiveBlock: activeBlock !== null,
      usedTodayCents: moneyToCents(usedToday),
      priorAttempts,
      limits,
      recordAutoBlock: () => this.recordAutoBlock(manager, params, limits, now),
    };
    return this.chain.handle(context);
  }

  private async resolveLimits(
    params: FraudCheckParams,
    manager?: EntityManager,
  ): Promise<FraudLimits> {
    // D-8: agents have their own daily limit and velocity setting.
    const dailyLimitKey =
      params.role === UserRole.AGENT
        ? 'daily_limit_agent'
        : params.verificationLevel === VerificationLevel.VERIFIED
          ? 'daily_limit_verified'
          : 'daily_limit_basic';
    const velocityKey =
      params.role === UserRole.AGENT
        ? 'velocity_max_attempts_agent'
        : 'velocity_max_attempts';
    return {
      minAmountCents: await this.configMoneyCents('min_amount', manager),
      maxAmountCents: await this.configMoneyCents('max_amount', manager),
      dailyLimitCents: await this.configMoneyCents(dailyLimitKey, manager),
      velocityMaxAttempts: await this.configInteger(velocityKey, manager),
      velocityWindowSeconds: await this.configInteger(
        'velocity_window_seconds',
        manager,
      ),
      velocityBlockSeconds: await this.configInteger(
        'velocity_block_seconds',
        manager,
      ),
    };
  }

  private async recordAutoBlock(
    manager: EntityManager,
    params: FraudCheckParams,
    limits: FraudLimits,
    now: Date,
  ): Promise<void> {
    const block = await this.createBlock(manager, {
      userId: params.userId,
      blockType: BlockType.AUTO,
      reason: 'VELOCITY_LIMIT_EXCEEDED',
      startsAt: now,
      expiresAt: new Date(now.getTime() + limits.velocityBlockSeconds * 1000),
      createdByUserId: null,
    });
    await this.audit.record(manager, {
      actorUserId: null,
      action: 'ACCOUNT_BLOCKED',
      entityType: 'AccountBlock',
      entityId: block.id,
      reason: 'velocity limit exceeded (auto block)',
      details: {
        userId: params.userId,
        blockType: BlockType.AUTO,
        expiresAt: block.expiresAt,
      },
    });
  }

  /** US-21: support creates a MANUAL block that stays until it is lifted. */
  async blockAccount(params: SupportBlockParams): Promise<AccountBlock> {
    const reason = String(params.reason ?? '').trim() || 'Blocked by support';
    if (reason.length > MAX_REASON_LENGTH) {
      throw new BadRequestException(
        `reason must be at most ${MAX_REASON_LENGTH} characters`,
      );
    }
    // Users are owned by Accounts & Wallet: unknown user -> 404.
    await this.wallets.getPayerProfile(params.userId);

    return this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const block = await this.createBlock(manager, {
        userId: params.userId,
        blockType: BlockType.MANUAL,
        reason,
        startsAt: now,
        expiresAt: null,
        createdByUserId: params.actorUserId,
      });
      await this.audit.record(manager, {
        actorUserId: params.actorUserId,
        action: 'ACCOUNT_BLOCKED',
        entityType: 'AccountBlock',
        entityId: block.id,
        reason: 'support account block (US-21)',
        details: { userId: params.userId, blockType: BlockType.MANUAL },
      });
      return block;
    });
  }

  /** US-21: support lifts every open block on the account and audits each one. */
  async unblockAccount(
    userId: string,
    actorUserId: string,
  ): Promise<{ userId: string; liftedBlocks: number }> {
    await this.wallets.getPayerProfile(userId);
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AccountBlock);
      const openBlocks = await repo.find({
        where: { userId, liftedAt: IsNull() },
      });
      const now = new Date();
      for (const block of openBlocks) {
        block.liftedAt = now;
        await repo.save(block);
        await this.audit.record(manager, {
          actorUserId,
          action: 'ACCOUNT_UNBLOCKED',
          entityType: 'AccountBlock',
          entityId: block.id,
          reason: 'support account unblock (US-21)',
          details: { userId, blockType: block.blockType },
        });
      }
      return { userId, liftedBlocks: openBlocks.length };
    });
  }

  private async findActiveBlock(
    manager: EntityManager,
    userId: string,
    now: Date,
  ): Promise<AccountBlock | null> {
    return manager
      .getRepository(AccountBlock)
      .createQueryBuilder('block')
      .where('block.user_id = :userId', { userId })
      .andWhere('block.lifted_at IS NULL')
      .andWhere('block.starts_at <= :now', { now })
      .andWhere('(block.expires_at IS NULL OR block.expires_at > :now)', { now })
      .orderBy('block.starts_at', 'DESC')
      .getOne();
  }

  private createBlock(
    manager: EntityManager,
    params: {
      userId: string;
      blockType: BlockType;
      reason: string;
      startsAt: Date;
      expiresAt: Date | null;
      createdByUserId: string | null;
    },
  ): Promise<AccountBlock> {
    const repo = manager.getRepository(AccountBlock);
    return repo.save(repo.create(params));
  }

  private async configValue(
    key: string,
    manager?: EntityManager,
  ): Promise<string> {
    const raw = await this.config.get(key, manager);
    const value = raw?.trim();
    return value && value.length > 0 ? value : CONFIG_DEFAULTS[key];
  }

  private async configMoneyCents(
    key: string,
    manager?: EntityManager,
  ): Promise<bigint> {
    return moneyToCents(await this.configValue(key, manager));
  }

  private async configInteger(
    key: string,
    manager?: EntityManager,
  ): Promise<number> {
    const raw = await this.configValue(key, manager);
    if (!/^\d+$/.test(raw)) {
      return Number(CONFIG_DEFAULTS[key]);
    }
    return Number(raw);
  }
}
