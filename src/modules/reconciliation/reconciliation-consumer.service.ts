import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { claimInboxEvent } from '../platform/database/inbox-dedup';
import { StreamMessage } from '../platform/redis/event-stream.port';
import { ReconciliationInbox } from './reconciliation-inbox.entity';

/**
 * Worker-side Reconciliation consumer skeleton (T16 / ADR-0002): records each
 * event_id in reconciliation_inbox for idempotency; projection & CSV matching
 * arrive in T18 (#28).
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
    }
    return claimed;
  }
}
