import { Injectable, Logger } from '@nestjs/common';
import { NotificationSender, NotificationSendRequest } from './notification-sender.port';

@Injectable()
export class ConsoleNotificationSender implements NotificationSender {
  private readonly logger = new Logger(ConsoleNotificationSender.name);

  async send(request: NotificationSendRequest): Promise<void> {
    this.logger.log(
      `[${request.channel}] ${request.target} ${request.paymentReference}: ${request.message}`,
    );
  }
}
