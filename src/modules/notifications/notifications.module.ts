import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConsoleNotificationSender } from './console-notification.sender';
import { Notification } from './notification.entity';
import { NotificationInbox } from './notification-inbox.entity';
import { NOTIFICATION_SENDER } from './notification-sender.port';
import { NotificationsConsumerService } from './notifications-consumer.service';
import { NotificationsService } from './notifications.service';

@Module({
  imports: [TypeOrmModule.forFeature([NotificationInbox, Notification])],
  providers: [
    NotificationsConsumerService,
    NotificationsService,
    { provide: NOTIFICATION_SENDER, useClass: ConsoleNotificationSender },
  ],
  exports: [NotificationsConsumerService],
})
export class NotificationsModule {}
