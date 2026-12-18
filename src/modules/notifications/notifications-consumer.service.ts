import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { claimInboxEvent } from '../platform/database/inbox-dedup';
import { OutboxEventPayload } from '../payment-processing/outbox-event.entity';
import { StreamMessage } from '../platform/redis/event-stream.port';
import { NotificationInbox } from './notification-inbox.entity';
import { NotificationsService } from './notifications.service';

/**
 * Worker-side Notifications consumer (T16/T17, ADR-0002): claims event_id in
 * notification_inbox for idempotency, then dispatches SMS/push notifications.
 */
@Injectable()
export class NotificationsConsumerService {
  private readonly logger = new Logger(NotificationsConsumerService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
  ) {}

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
      return false;
    }

    try {
      await this.notifications.handleEnrichedEvent(
        message.payload as unknown as OutboxEventPayload,
      );
      return true;
    } catch (err) {
      // Allow redelivery if processing failed before the event was fully handled.
      await this.dataSource
        .getRepository(NotificationInbox)
        .delete({ eventId: String(message.payload?.event_id ?? '') });
      throw err;
    }
  }
}
