import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import {
  assertNonNegativeMoney,
  assertPositiveMoney,
  normalizeMoney,
} from '../platform/money/money';
import { isUuid } from '../platform/validation/uuid';
import { AccountsWalletService } from './accounts-wallet.service';
import { Refund, RefundStatus } from './refund.entity';
import {
  RefundPort,
  RefundView,
  RequestRefundParams,
} from './refund.port';

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  if (code === '23505') return true;
  const driverError = (err as { driverError?: { code?: string } })?.driverError;
  return driverError?.code === '23505';
}

function toRefundView(refund: Refund): RefundView {
  return {
    id: refund.id,
    paymentId: refund.paymentId,
    requestedByUserId: refund.requestedByUserId,
    decidedByUserId: refund.decidedByUserId,
    status: refund.status,
    amount: normalizeMoney(refund.amount),
    feeAmount: normalizeMoney(refund.feeAmount),
    reason: refund.reason,
    createdAt: refund.createdAt,
    decidedAt: refund.decidedAt,
  };
}

@Injectable()
export class RefundsService implements RefundPort {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Refund)
    private readonly refunds: Repository<Refund>,
    private readonly wallets: AccountsWalletService,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
  ) {}

  /**
   * US-27: creates a PENDING Refund and moves no money. A second open or
   * approved refund for the same payment is refused (409), including across
   * concurrent requests (partial unique index).
   */
  async requestRefund(params: RequestRefundParams): Promise<RefundView> {
    const amount = assertPositiveMoney(String(params.amount ?? ''));
    const fee = assertNonNegativeMoney(String(params.fee ?? ''));
    const reason = this.normalizeReason(params.reason);

    try {
      return await this.dataSource.transaction(async (manager) => {
        const repo = manager.getRepository(Refund);
        const refund = await repo.save(
          repo.create({
            paymentId: params.paymentId,
            requestedByUserId: params.requestedByUserId,
            decidedByUserId: null,
            status: RefundStatus.PENDING,
            amount,
            feeAmount: fee,
            reason,
            decidedAt: null,
          }),
        );
        await this.audit.record(manager, {
          actorUserId: params.requestedByUserId,
          action: 'REFUND_REQUESTED',
          entityType: 'Refund',
          entityId: refund.id,
          reason: 'refund requested for completed payment (US-27)',
          details: {
            paymentId: params.paymentId,
            amount,
            feeAmount: fee,
            reason,
          },
        });
        return toRefundView(refund);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          'An active refund already exists for this payment',
        );
      }
      throw err;
    }
  }

  /**
   * US-27/D-9: support approval posts compensating ledger entries (amount +
   * fee back to the payer, commission reversed) and marks the refund
   * APPROVED. The payment row is not touched and stays Completed. If an
   * agent's wallet cannot cover the commission reversal, the whole approval
   * rolls back and the refund stays PENDING for support.
   */
  async approveRefund(
    refundId: string,
    decidedByUserId: string,
  ): Promise<RefundView> {
    if (!isUuid(refundId)) {
      throw new NotFoundException('Refund not found');
    }
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Refund);
      const refund = await repo.findOne({
        where: { id: refundId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!refund) {
        throw new NotFoundException('Refund not found');
      }
      if (refund.status !== RefundStatus.PENDING) {
        throw new ConflictException(
          `Refund is already ${refund.status} and cannot be approved`,
        );
      }

      await this.wallets.applyRefund({
        paymentId: refund.paymentId,
        refundId: refund.id,
        amount: refund.amount,
        fee: refund.feeAmount,
        transactionId: randomUUID(),
        actorUserId: decidedByUserId,
        reason: 'support approved completed-payment refund (US-27/D-9)',
        entityManager: manager,
      });

      refund.status = RefundStatus.APPROVED;
      refund.decidedByUserId = decidedByUserId;
      refund.decidedAt = new Date();
      const saved = await repo.save(refund);

      await this.audit.record(manager, {
        actorUserId: decidedByUserId,
        action: 'REFUND_APPROVED',
        entityType: 'Refund',
        entityId: saved.id,
        reason: 'support approved refund; compensating entries posted',
        details: {
          paymentId: saved.paymentId,
          amount: normalizeMoney(saved.amount),
          feeAmount: normalizeMoney(saved.feeAmount),
        },
      });
      return toRefundView(saved);
    });
  }

  /** Support rejects a PENDING refund; no money moves. */
  async rejectRefund(
    refundId: string,
    decidedByUserId: string,
    reason?: string | null,
  ): Promise<RefundView> {
    if (!isUuid(refundId)) {
      throw new NotFoundException('Refund not found');
    }
    const rejectReason = this.normalizeReason(reason);
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Refund);
      const refund = await repo.findOne({
        where: { id: refundId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!refund) {
        throw new NotFoundException('Refund not found');
      }
      if (refund.status !== RefundStatus.PENDING) {
        throw new ConflictException(
          `Refund is already ${refund.status} and cannot be rejected`,
        );
      }
      refund.status = RefundStatus.REJECTED;
      refund.decidedByUserId = decidedByUserId;
      refund.decidedAt = new Date();
      const saved = await repo.save(refund);
      await this.audit.record(manager, {
        actorUserId: decidedByUserId,
        action: 'REFUND_REJECTED',
        entityType: 'Refund',
        entityId: saved.id,
        reason: rejectReason ?? 'support rejected refund request',
        details: {
          paymentId: saved.paymentId,
          amount: normalizeMoney(saved.amount),
          feeAmount: normalizeMoney(saved.feeAmount),
          rejectReason,
        },
      });
      return toRefundView(saved);
    });
  }

  async getRefund(refundId: string): Promise<RefundView | null> {
    if (!isUuid(refundId)) return null;
    const refund = await this.refunds.findOne({ where: { id: refundId } });
    return refund ? toRefundView(refund) : null;
  }

  private normalizeReason(reason?: string | null): string | null {
    if (reason === undefined || reason === null) return null;
    const trimmed = String(reason).trim();
    if (!trimmed) return null;
    if (trimmed.length > 200) {
      throw new BadRequestException('reason must be at most 200 characters');
    }
    return trimmed;
  }
}
