import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { normalizeMoney } from '../platform/money/money';
import { claimInboxEvent } from '../platform/database/inbox-dedup';
import { StreamMessage } from '../platform/redis/event-stream.port';
import { ReconciliationInbox } from './reconciliation-inbox.entity';
import { ReconciliationPaymentView } from './reconciliation-payment-view.entity';

interface ProjectionEventPayload {
  event_id?: unknown;
  payment_reference?: unknown;
  biller_service_id?: unknown;
  amount?: unknown;
  state?: unknown;
}

/**
 * Worker-side Reconciliation consumer (T16/T18, ADR-0002/ADR-0003): claims
 * event_id in reconciliation_inbox for idempotency, then upserts the small
 * reconciliation_payment_view projection from the enriched event payload.
 */
@Injectable()
export class ReconciliationConsumerService {
  private readonly logger = new Logger(ReconciliationConsumerService.name);

  constructor(private readonly dataSource: DataSource) {}

  async handleEvent(message: StreamMessage): Promise<boolean> {
    const claimed = await claimInboxEvent(
      this.dataSource,
      ReconciliationInbox,
      message,
    );
    if (!claimed) {
      this.logger.debug(
        `Duplicate event ${String(message.payload?.event_id)} skipped in reconciliation_inbox`,
      );
      return false;
    }

    try {
      await this.projectEvent(message);
      return true;
    } catch (err) {
      // Allow redelivery if projection failed after the inbox row was written.
      await this.dataSource
        .getRepository(ReconciliationInbox)
        .delete({ eventId: String(message.payload?.event_id ?? '') });
      throw err;
    }
  }

  private async projectEvent(message: StreamMessage): Promise<void> {
    const payload = (message.payload ?? {}) as ProjectionEventPayload;
    const paymentReference = String(payload.payment_reference ?? '').trim();
    const state = String(payload.state ?? '').trim();
    if (!paymentReference || !state) return;

    const rawAmount = String(payload.amount ?? '').trim();
    const amount = rawAmount ? normalizeMoney(rawAmount) : '0.00';
    const billerServiceId =
      typeof payload.biller_service_id === 'string' &&
      payload.biller_service_id.trim()
        ? payload.biller_service_id.trim()
        : null;

    await this.dataSource.getRepository(ReconciliationPaymentView).upsert(
      {
        paymentReference,
        paymentId: null,
        billerServiceId,
        amount,
        state,
        lastEventId: String(payload.event_id ?? '').trim(),
        updatedAt: new Date(),
      },
      ['paymentReference'],
    );
  }
}
