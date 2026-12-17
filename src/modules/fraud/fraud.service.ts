import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { UserRole } from '../auth/user-role.enum';
import { VerificationLevel } from '../auth/verification-level.enum';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import { CONFIG_PORT, ConfigPort } from '../platform/config/config.port';
import { moneyToCents } from '../platform/money/money';
import { AccountBlock, BlockType } from './account-block.entity';
import { startOfCairoDay } from './cairo-time';
import { FRAUD_HISTORY_PORT, FraudHistoryPort } from './fraud-history.port';

export type FraudRejectionReason =
  | 'ACCOUNT_BLOCKED'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'DAILY_LIMIT_EXCEEDED'
  | 'VELOCITY_LIMIT_EXCEEDED';

export type FraudDecision =
  | { allowed: true }
  | { allowed: false; reason: FraudRejectionReason };

export interface FraudCheckParams {
  userId: string;
  role: UserRole;
  verificationLevel: VerificationLevel;
  amount: string;
  /** Current payment row, excluded from the attempt count (D-4). */
  paymentId: string;
}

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
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(AccountBlock)
    private readonly blocks: Repository<AccountBlock>,
    @Inject(CONFIG_PORT)
    private readonly config: ConfigPort,
    @Inject(FRAUD_HISTORY_PORT)
    private readonly history: FraudHistoryPort,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
  ) {}

  /**
   * Evaluates the fraud rules for one payment, in order: blocked account,
   * amount range, daily limit, velocity. A velocity rejection stores an
   * AUTO block in the same transaction. Runs inside the caller's
   * transaction when a manager is given, so block + rejection commit
   * together.
   */
  async evaluatePayment(
    params: FraudCheckParams,
    manager?: EntityManager,
  ): Promise<FraudDecision> {
    const now = new Date();
    if (manager) {
      return this.evaluateWithManager(manager, params, now);
    }
    return this.dataSource.transaction((tx) =>
      this.evaluateWithManager(tx, params, now),
    );
  }

  private async evaluateWithManager(
    manager: EntityManager,
    params: FraudCheckParams,
    now: Date,
  ): Promise<FraudDecision> {
    const activeBlock = await this.findActiveBlock(manager, params.userId, now);
    if (activeBlock) {
      return { allowed: false, reason: 'ACCOUNT_BLOCKED' };
    }

    const amountCents = moneyToCents(params.amount);
    const minCents = await this.configMoneyCents('min_amount');
    const maxCents = await this.configMoneyCents('max_amount');
    if (amountCents < minCents || amountCents > maxCents) {
      return { allowed: false, reason: 'AMOUNT_OUT_OF_RANGE' };
    }

    // D-2: daily totals reset at midnight Africa/Cairo; D-1 counts only
    // in-flight and completed payments (the history port filters states).
    const dayStart = startOfCairoDay(now);
    const usedToday = await this.history.dailyBillTotal(params.userId, dayStart);
    const limitKey =
      params.role === UserRole.AGENT
        ? 'daily_limit_agent'
        : params.verificationLevel === VerificationLevel.VERIFIED
          ? 'daily_limit_verified'
          : 'daily_limit_basic';
    const limitCents = await this.configMoneyCents(limitKey);
    if (moneyToCents(usedToday) + amountCents > limitCents) {
      return { allowed: false, reason: 'DAILY_LIMIT_EXCEEDED' };
    }

    // D-4: every new attempt counts, including rejected ones; replays with
    // the same idempotency key never create a payment row, and the current
    // payment is excluded from the count. D-8: agents have their own
    // velocity setting (default 0 = no velocity rule).
    const maxAttemptsKey =
      params.role === UserRole.AGENT
        ? 'velocity_max_attempts_agent'
        : 'velocity_max_attempts';
    const maxAttempts = await this.configInteger(maxAttemptsKey);
    if (maxAttempts > 0) {
      const windowSeconds = await this.configInteger('velocity_window_seconds');
      const since = new Date(now.getTime() - windowSeconds * 1000);
      const priorAttempts = await this.history.countAttemptsSince(
        params.userId,
        since,
        params.paymentId,
      );
      if (priorAttempts >= maxAttempts) {
        const blockSeconds = await this.configInteger('velocity_block_seconds');
        const block = await this.createBlock(manager, {
          userId: params.userId,
          blockType: BlockType.AUTO,
          reason: 'VELOCITY_LIMIT_EXCEEDED',
          startsAt: now,
          expiresAt: new Date(now.getTime() + blockSeconds * 1000),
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
        return { allowed: false, reason: 'VELOCITY_LIMIT_EXCEEDED' };
      }
    }

    return { allowed: true };
  }

  /** US-21: support creates a MANUAL block that stays until it is lifted. */
  async blockAccount(params: SupportBlockParams): Promise<AccountBlock> {
    const reason = String(params.reason ?? '').trim() || 'Blocked by support';
    if (reason.length > MAX_REASON_LENGTH) {
      throw new BadRequestException(
        `reason must be at most ${MAX_REASON_LENGTH} characters`,
      );
    }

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

  private async configValue(key: string): Promise<string> {
    const raw = await this.config.get(key);
    const value = raw?.trim();
    return value && value.length > 0 ? value : CONFIG_DEFAULTS[key];
  }

  private async configMoneyCents(key: string): Promise<bigint> {
    return moneyToCents(await this.configValue(key));
  }

  private async configInteger(key: string): Promise<number> {
    const raw = await this.configValue(key);
    if (!/^\d+$/.test(raw)) {
      return Number(CONFIG_DEFAULTS[key]);
    }
    return Number(raw);
  }
}
