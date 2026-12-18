import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OutboxEventPayload } from '../payment-processing/outbox-event.entity';
import { renderNotificationMessage } from './notification-message';
import { NOTIFICATION_SENDER, NotificationSender } from './notification-sender.port';
import {
  Notification,
  NotificationChannel,
  NotificationStatus,
} from './notification.entity';

const MAX_ATTEMPTS = 3;

interface NotificationObserver {
  channel: NotificationChannel;
  notify: (params: { target: string; message: string; payload: OutboxEventPayload }) => Promise<void>;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly observers: NotificationObserver[];

  constructor(
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
    @Inject(NOTIFICATION_SENDER)
    sender: NotificationSender,
  ) {
    this.observers = [NotificationChannel.SMS, NotificationChannel.PUSH].map((channel) => ({
      channel,
      notify: async ({ target, message, payload }) =>
        sender.send({
          channel,
          target,
          message,
          paymentReference: payload.payment_reference,
          eventId: payload.event_id,
        }),
    }));
  }

  async handleEnrichedEvent(payload: OutboxEventPayload): Promise<void> {
    const message = renderNotificationMessage(payload);
    if (!message) return;

    const target = payload.notification_target?.phone;
    if (!target) {
      this.logger.warn(
        `Notification skipped for event ${payload.event_id}: missing notification_target`,
      );
      await this.markMissingTarget(payload, message);
      return;
    }

    for (const observer of this.observers) {
      await this.deliverWithRetry(observer, { target, message, payload });
    }
  }

  /** A missing target is recorded, not silently acked away. */
  private async markMissingTarget(
    payload: OutboxEventPayload,
    message: string,
  ): Promise<void> {
    for (const observer of this.observers) {
      const notification = await this.getOrCreateNotification(
        observer.channel,
        payload,
        message,
      );
      if (notification.status === NotificationStatus.SENT) continue;
      notification.status = NotificationStatus.UNDELIVERED;
      notification.lastError = 'missing notification_target';
      await this.notifications.save(notification);
    }
  }

  private async getOrCreateNotification(
    channel: NotificationChannel,
    payload: OutboxEventPayload,
    message: string,
  ): Promise<Notification> {
    const existing = await this.notifications.findOne({
      where: { eventId: payload.event_id, channel },
    });
    if (existing) return existing;
    return this.notifications.create({
      eventId: payload.event_id,
      paymentReference: payload.payment_reference,
      channel,
      status: NotificationStatus.PENDING,
      message,
      attemptCount: 0,
      lastError: null,
    });
  }

  private async deliverWithRetry(
    observer: NotificationObserver,
    params: { target: string; message: string; payload: OutboxEventPayload },
  ): Promise<void> {
    const { target, message, payload } = params;
    const channel = observer.channel;
    const notification = await this.getOrCreateNotification(
      channel,
      payload,
      message,
    );
    if (
      notification.status === NotificationStatus.SENT ||
      notification.status === NotificationStatus.UNDELIVERED
    ) {
      return;
    }

    for (let attempt = notification.attemptCount; attempt < MAX_ATTEMPTS; attempt += 1) {
      notification.attemptCount = attempt + 1;
      notification.status = NotificationStatus.PENDING;
      notification.lastError = null;
      // Persist the attempt before the external send so a crash still
      // leaves an accurate attempt count and a visible row.
      await this.notifications.save(notification);
      try {
        await observer.notify({ target, message, payload });
        notification.status = NotificationStatus.SENT;
        notification.lastError = null;
        await this.notifications.save(notification);
        return;
      } catch (err) {
        notification.lastError = (err instanceof Error
          ? err.message
          : String(err)
        ).slice(0, 500);
        notification.status = NotificationStatus.PENDING;
        await this.notifications.save(notification);
      }
    }

    notification.status = NotificationStatus.UNDELIVERED;
    await this.notifications.save(notification);
    this.logger.warn(
      `Notification ${channel} for ${payload.payment_reference} marked UNDELIVERED after ${MAX_ATTEMPTS} attempts`,
    );
  }
}
