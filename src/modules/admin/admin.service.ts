import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { VerificationLevel } from '../auth/verification-level.enum';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import {
  CONFIG_WRITE_PORT,
  ConfigWritePort,
} from '../platform/config/config-write.port';
import { moneyToCents } from '../platform/money/money';

const MONEY_CONFIG_KEYS = new Set([
  'daily_limit_basic',
  'daily_limit_verified',
  'daily_limit_agent',
  'min_amount',
  'max_amount',
]);

@Injectable()
export class AdminService {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(CONFIG_WRITE_PORT)
    private readonly configWrite: ConfigWritePort,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
    private readonly accountsWallet: AccountsWalletService,
  ) {}

  /**
   * US-24/NFR-8: update an editable fee/limit/toggle value and audit
   * old + new value in the same transaction. The next CONFIG_PORT read
   * sees the new value with no restart.
   */
  async updateConfig(
    key: string,
    rawValue: unknown,
    actorUserId: string | null,
  ): Promise<{ key: string; value: string }> {
    if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
      throw new BadRequestException('value must be a non-empty string');
    }
    const value = rawValue.trim();
    if (value.length > 200) {
      throw new BadRequestException('value must be at most 200 characters');
    }
    if (MONEY_CONFIG_KEYS.has(key) && moneyToCents(value) <= 0n) {
      throw new BadRequestException('value must be a positive amount');
    }

    return this.dataSource.transaction(async (manager) => {
      const outcome = await this.configWrite.update(manager, {
        key,
        value,
        updatedBy: actorUserId,
      });
      if (!outcome) {
        throw new NotFoundException('Config setting not found');
      }

      await this.audit.record(manager, {
        actorUserId,
        action: 'CONFIG_UPDATED',
        entityType: 'ConfigSetting',
        entityId: key,
        reason: 'admin config update (US-24)',
        details: {
          key,
          oldValue: outcome.oldValue,
          newValue: outcome.newValue,
        },
      });
      return { key: outcome.key, value: outcome.newValue };
    });
  }

  /** US-2: upgrade a customer to VERIFIED (users are owned by Accounts & Wallet). */
  verifyUser(
    userId: string,
    actorUserId: string | null,
  ): Promise<{ userId: string; verificationLevel: VerificationLevel }> {
    return this.accountsWallet.verifyCustomer(userId, actorUserId);
  }
}
