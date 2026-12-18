import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationInbox } from './notification-inbox.entity';
import { NotificationsConsumerService } from './notifications-consumer.service';

@Module({
  imports: [TypeOrmModule.forFeature([NotificationInbox])],
  providers: [NotificationsConsumerService],
  exports: [NotificationsConsumerService],
})
export class NotificationsModule {}
