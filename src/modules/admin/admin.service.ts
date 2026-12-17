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
import { normalizeMoney } from '../platform/money/money';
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

export interface DailyTotalsReport {
  date: string;
  paymentCount: number;
  paymentAmount: string;
  feesEarned: string;
  commissionsPaid: string;
  failuresPerBiller: Array<{
    billerId: string;
    billerCode: string;
    billerName: string;
    failedPayments: number;
  }>;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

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

  /**
   * US-28: daily totals for the Africa/Cairo calendar day. Completed
   * payments count toward payment/fee totals; Failed payments are
   * grouped per biller; commissions are summed from COMMISSION ledger
   * entries. The day window is computed in Cairo time (D-2).
   */
  async getDailyTotals(date: string): Promise<DailyTotalsReport> {
    const day = String(date ?? '').trim();
    if (!DATE_PATTERN.test(day)) {
      throw new BadRequestException('date must be YYYY-MM-DD');
    }
    const [y, m, d] = day.split('-').map(Number);
    const calendar = new Date(Date.UTC(y, m - 1, d));
    if (
      calendar.getUTCFullYear() !== y ||
      calendar.getUTCMonth() !== m - 1 ||
      calendar.getUTCDate() !== d
    ) {
      throw new BadRequestException('date must be YYYY-MM-DD');
    }

    const [totals] = (await this.dataSource.query(
      `
      WITH bounds AS (
        SELECT
          (($1::date)::timestamp AT TIME ZONE 'Africa/Cairo') AS start_at,
          ((($1::date) + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo') AS end_at
      )
      SELECT
        COALESCE(SUM(CASE WHEN p.state = 'Completed' THEN 1 ELSE 0 END), 0)::int AS "paymentCount",
        COALESCE(SUM(CASE WHEN p.state = 'Completed' THEN p.amount ELSE 0 END), 0)::text AS "paymentAmount",
        COALESCE(SUM(CASE WHEN p.state = 'Completed' THEN p.fee ELSE 0 END), 0)::text AS "feesEarned"
      FROM "payments" p, bounds b
      WHERE p."created_at" >= b.start_at AND p."created_at" < b.end_at
      `,
      [day],
    )) as Array<{ paymentCount: number; paymentAmount: string; feesEarned: string }>;

    const [commission] = (await this.dataSource.query(
      `
      WITH bounds AS (
        SELECT
          (($1::date)::timestamp AT TIME ZONE 'Africa/Cairo') AS start_at,
          ((($1::date) + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo') AS end_at
      )
      -- Only the positive leg is paid to the agent; the FEE_INCOME
      -- offset leg is negative, so netting both would always be zero.
      SELECT COALESCE(SUM(le.amount), 0)::text AS "commissionsPaid"
      FROM "ledger_entries" le, bounds b
      WHERE le."type" = 'COMMISSION'
        AND le."amount" > 0
        AND le."created_at" >= b.start_at AND le."created_at" < b.end_at
      `,
      [day],
    )) as Array<{ commissionsPaid: string }>;

    const failures = (await this.dataSource.query(
      `
      WITH bounds AS (
        SELECT
          (($1::date)::timestamp AT TIME ZONE 'Africa/Cairo') AS start_at,
          ((($1::date) + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo') AS end_at
      )
      SELECT
        b.id AS "billerId",
        b.code AS "billerCode",
        b.name AS "billerName",
        COUNT(p.id)::int AS "failedPayments"
      FROM "payments" p
      JOIN bounds bd ON p."created_at" >= bd.start_at AND p."created_at" < bd.end_at
      JOIN "biller_services" bs ON bs.id = p."biller_service_id"
      JOIN "billers" b ON b.id = bs."biller_id"
      WHERE p.state = 'Failed'
      GROUP BY b.id, b.code, b.name
      ORDER BY b.code ASC
      `,
      [day],
    )) as Array<{
      billerId: string;
      billerCode: string;
      billerName: string;
      failedPayments: number;
    }>;

    return {
      date: day,
      paymentCount: Number(totals?.paymentCount ?? 0),
      paymentAmount: normalizeMoney(String(totals?.paymentAmount ?? '0')),
      feesEarned: normalizeMoney(String(totals?.feesEarned ?? '0')),
      commissionsPaid: normalizeMoney(String(commission?.commissionsPaid ?? '0')),
      failuresPerBiller: failures.map((row) => ({
        billerId: row.billerId,
        billerCode: row.billerCode,
        billerName: row.billerName,
        failedPayments: Number(row.failedPayments),
      })),
    };
  }
}
