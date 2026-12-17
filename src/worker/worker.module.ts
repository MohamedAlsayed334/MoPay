import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { DatabaseModule } from '../modules/platform/database/database.module';
import { RedisModule } from '../modules/platform/redis/redis.module';
import { ReconciliationModule } from '../modules/reconciliation/reconciliation.module';
import { StreamWorkerService } from './stream-worker.service';

/**
 * Separate worker runtime container entrypoint (ADR-0001 / ADR-0003).
 * Imports only consumer modules and platform DB/Redis — never payments or
 * wallets/ledger modules.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    RedisModule,
    NotificationsModule,
    ReconciliationModule,
  ],
  providers: [StreamWorkerService],
})
export class WorkerModule {}
