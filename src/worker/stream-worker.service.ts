import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationsConsumerService } from '../modules/notifications/notifications-consumer.service';
import {
  EVENT_STREAM_PORT,
  EventStreamPort,
  PAYLINK_EVENTS_STREAM,
  StreamMessage,
} from '../modules/platform/redis/event-stream.port';
import { ReconciliationConsumerService } from '../modules/reconciliation/reconciliation-consumer.service';

export interface GroupPollStats {
  read: number;
  processed: number;
  deduplicated: number;
}

export interface WorkerPollResult {
  notifications: GroupPollStats;
  reconciliation: GroupPollStats;
}

interface ConsumerBinding {
  key: keyof WorkerPollResult;
  group: string;
  consumer: string;
  handle: (message: StreamMessage) => Promise<boolean>;
}

/**
 * Worker runtime polling Redis Streams consumer groups (ADR-0001 / ADR-0002).
 * Runs without HTTP controllers or payment/ledger module access.
 */
@Injectable()
export class StreamWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StreamWorkerService.name);
  private readonly ensuredGroups = new Set<string>();
  private readonly bindings: ConsumerBinding[];
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;

  constructor(
    @Inject(EVENT_STREAM_PORT)
    private readonly stream: EventStreamPort,
    private readonly notifications: NotificationsConsumerService,
    private readonly reconciliation: ReconciliationConsumerService,
    private readonly config: ConfigService,
  ) {
    const suffix = process.pid;
    this.bindings = [
      {
        key: 'notifications',
        group: 'notifications',
        consumer: `notifications-${suffix}`,
        handle: (message) => this.notifications.handleEvent(message),
      },
      {
        key: 'reconciliation',
        group: 'reconciliation',
        consumer: `reconciliation-${suffix}`,
        handle: (message) => this.reconciliation.handleEvent(message),
      },
    ];
  }

  onModuleInit(): void {
    const nodeEnv = this.config.get<string>('NODE_ENV');
    const intervalMs = Number(
      this.config.get<string>('WORKER_POLL_INTERVAL_MS', '1000'),
    );
    if (nodeEnv === 'test' || !Number.isFinite(intervalMs) || intervalMs <= 0) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async ensureGroups(): Promise<void> {
    for (const binding of this.bindings) {
      if (this.ensuredGroups.has(binding.group)) continue;
      await this.stream.ensureConsumerGroup(
        PAYLINK_EVENTS_STREAM,
        binding.group,
      );
      this.ensuredGroups.add(binding.group);
    }
  }

  async pollOnce(batchSize = 50): Promise<WorkerPollResult> {
    const result: WorkerPollResult = {
      notifications: { read: 0, processed: 0, deduplicated: 0 },
      reconciliation: { read: 0, processed: 0, deduplicated: 0 },
    };

    for (const binding of this.bindings) {
      result[binding.key] = await this.pollGroup(binding, batchSize);
    }
    return result;
  }

  private async pollGroup(
    binding: ConsumerBinding,
    batchSize: number,
  ): Promise<GroupPollStats> {
    const stats: GroupPollStats = { read: 0, processed: 0, deduplicated: 0 };
    if (!this.ensuredGroups.has(binding.group)) {
      await this.stream.ensureConsumerGroup(
        PAYLINK_EVENTS_STREAM,
        binding.group,
      );
      this.ensuredGroups.add(binding.group);
    }

    let messages: StreamMessage[];
    try {
      messages = await this.stream.readGroup(
        PAYLINK_EVENTS_STREAM,
        binding.group,
        binding.consumer,
        batchSize,
      );
    } catch (err) {
      // Clear cached group state so a Redis restart re-creates the group.
      this.ensuredGroups.delete(binding.group);
      throw err;
    }

    stats.read = messages.length;
    const ackIds: string[] = [];

    for (const message of messages) {
      try {
        const claimed = await binding.handle(message);
        if (claimed) {
          stats.processed += 1;
        } else {
          stats.deduplicated += 1;
        }
        ackIds.push(message.id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `Worker group ${binding.group} failed handling ${message.id}: ${msg}`,
        );
      }
    }

    if (ackIds.length > 0) {
      await this.stream.ack(PAYLINK_EVENTS_STREAM, binding.group, ackIds);
    }
    return stats;
  }

  private async tick(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.pollOnce();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Worker poll tick failed (will retry): ${msg}`);
    } finally {
      this.polling = false;
    }
  }
}
