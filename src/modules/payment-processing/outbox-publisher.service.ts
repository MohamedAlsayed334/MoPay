import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  EVENT_STREAM_PORT,
  EventStreamPort,
  PAYLINK_EVENTS_STREAM,
} from '../platform/redis/event-stream.port';
import { OutboxEvent, OutboxStatus } from './outbox-event.entity';

export interface OutboxPublishResult {
  claimed: number;
  published: number;
  failed: number;
}

/**
 * ADR-0001 / ADR-0002: polls PENDING outbox_events with FOR UPDATE SKIP LOCKED
 * and publishes them to Redis Streams (`paylink.events`). Broker outages leave
 * rows PENDING without rolling back or blocking payment transactions.
 */
@Injectable()
export class OutboxPublisherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxPublisherService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(EVENT_STREAM_PORT)
    private readonly stream: EventStreamPort,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    const nodeEnv = this.config.get<string>('NODE_ENV');
    const intervalMs = Number(
      this.config.get<string>('OUTBOX_POLL_INTERVAL_MS', '1000'),
    );
    if (nodeEnv === 'test' || !Number.isFinite(intervalMs) || intervalMs <= 0) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async publishPendingBatch(limit = 50): Promise<OutboxPublishResult> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(OutboxEvent);
      const rows = await repo
        .createQueryBuilder('outbox')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .where('outbox.status = :status', { status: OutboxStatus.PENDING })
        .orderBy('outbox.createdAt', 'ASC')
        .addOrderBy('outbox.id', 'ASC')
        .limit(limit)
        .getMany();

      let published = 0;
      let failed = 0;

      for (const row of rows) {
        row.attempts += 1;
        try {
          await this.stream.publish(
            PAYLINK_EVENTS_STREAM,
            row.eventType,
            row.payload as unknown as Record<string, unknown>,
          );
          row.status = OutboxStatus.PUBLISHED;
          row.publishedAt = new Date();
          row.lastError = null;
          published += 1;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          row.lastError = message.slice(0, 500);
          failed += 1;
          this.logger.warn(
            `Outbox publish failed for event ${row.id} (${row.eventType}): ${row.lastError}`,
          );
        }
        await repo.save(row);
      }

      return { claimed: rows.length, published, failed };
    });
  }

  private async tick(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.publishPendingBatch();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Outbox poll tick failed: ${message}`);
    } finally {
      this.polling = false;
    }
  }
}
