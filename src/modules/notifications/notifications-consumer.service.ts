import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { claimInboxEvent } from '../platform/database/inbox-dedup';
import { StreamMessage } from '../platform/redis/event-stream.port';
import { NotificationInbox } from './notification-inbox.entity';

/**
 * Worker-side Notifications consumer skeleton (T16 / ADR-0002): records each
 * event_id in notification_inbox for idempotency; SMS/push dispatch arrives
 * in T17 (#27).
 */
@Injectable()
export class NotificationsConsumerService {
  private readonly logger = new Logger(NotificationsConsumerService.name);

  constructor(private readonly dataSource: DataSource) {}

  async handleEvent(message: StreamMessage): Promise<boolean> {
    const claimed = await claimInboxEvent(
      this.dataSource,
      NotificationInbox,
      message,
    );
    if (!claimed) {
      this.logger.debug(
        `Duplicate event ${String(message.payload?.event_id)} skipped in notification_inbox`,
      );
    }
    return claimed;
  }
}
