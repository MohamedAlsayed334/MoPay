import { Inject, Injectable } from '@nestjs/common';
import type { RedisClientType } from 'redis';
import {
  EventStreamPort,
  REDIS_CLIENT,
  StreamMessage,
} from './event-stream.port';

@Injectable()
export class RedisEventStreamAdapter implements EventStreamPort {
  constructor(
    @Inject(REDIS_CLIENT)
    private readonly client: RedisClientType,
  ) {}

  async publish(
    stream: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<string> {
    this.assertReady();
    return this.client.xAdd(stream, '*', {
      eventType,
      payload: JSON.stringify(payload),
    });
  }

  async ensureConsumerGroup(stream: string, group: string): Promise<void> {
    this.assertReady();
    try {
      await this.client.xGroupCreate(stream, group, '0', { MKSTREAM: true });
    } catch (err) {
      if (isBusyGroupError(err)) {
        return;
      }
      throw err;
    }
  }

  async readGroup(
    stream: string,
    group: string,
    consumer: string,
    count: number,
  ): Promise<StreamMessage[]> {
    this.assertReady();
    const response = await this.client.xReadGroup(
      group,
      consumer,
      [{ key: stream, id: '>' }],
      { COUNT: count },
    );
    if (!response || response.length === 0) {
      return [];
    }

    const messages: StreamMessage[] = [];
    for (const streamEntry of response) {
      for (const entry of streamEntry.messages) {
        const fields = entry.message as Record<string, string>;
        messages.push({
          id: entry.id,
          eventType: fields.eventType ?? '',
          payload: parsePayload(fields.payload),
        });
      }
    }
    return messages;
  }

  async ack(stream: string, group: string, messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return;
    this.assertReady();
    await this.client.xAck(stream, group, messageIds);
  }

  private assertReady(): void {
    if (!this.client.isReady) {
      throw new Error('Redis client is not ready');
    }
  }
}

function isBusyGroupError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes('BUSYGROUP');
}

function parsePayload(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}
