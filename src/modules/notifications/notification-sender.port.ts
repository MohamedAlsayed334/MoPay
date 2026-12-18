import { NotificationChannel } from './notification.entity';

export const NOTIFICATION_SENDER = Symbol('NOTIFICATION_SENDER');

export interface NotificationSendRequest {
  channel: NotificationChannel;
  target: string;
  message: string;
  paymentReference: string;
  eventId: string;
}

export interface NotificationSender {
  send(request: NotificationSendRequest): Promise<void>;
}
