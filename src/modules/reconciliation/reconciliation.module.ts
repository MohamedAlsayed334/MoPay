import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReconciliationInbox } from './reconciliation-inbox.entity';
import { ReconciliationConsumerService } from './reconciliation-consumer.service';

@Module({
  imports: [TypeOrmModule.forFeature([ReconciliationInbox])],
  providers: [ReconciliationConsumerService],
  exports: [ReconciliationConsumerService],
})
export class ReconciliationModule {}
