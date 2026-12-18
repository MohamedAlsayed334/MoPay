import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module';
import { HttpInternalCommandClient } from './http-internal-command.client';
import { INTERNAL_COMMAND_CLIENT } from './internal-command.client';
import { ReconciliationConsumerService } from './reconciliation-consumer.service';
import { ReconciliationInbox } from './reconciliation-inbox.entity';
import { ReconciliationItem } from './reconciliation-item.entity';
import { ReconciliationPaymentView } from './reconciliation-payment-view.entity';
import { ReconciliationService } from './reconciliation.service';
import { SettlementFile } from './settlement-file.entity';

@Module({
  imports: [
    ConfigModule,
    BillerIntegrationModule,
    TypeOrmModule.forFeature([
      ReconciliationInbox,
      SettlementFile,
      ReconciliationItem,
      ReconciliationPaymentView,
    ]),
  ],
  providers: [
    ReconciliationConsumerService,
    ReconciliationService,
    { provide: INTERNAL_COMMAND_CLIENT, useClass: HttpInternalCommandClient },
  ],
  exports: [ReconciliationConsumerService, ReconciliationService],
})
export class ReconciliationModule {}
