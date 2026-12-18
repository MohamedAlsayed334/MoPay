export const REDIS_CLIENT = Symbol('REDIS_CLIENT');
export const EVENT_STREAM_PORT = Symbol('EVENT_STREAM_PORT');
export const PAYLINK_EVENTS_STREAM = 'paylink.events';

export interface StreamMessage {
  id: string;
  eventType: string;
  payload: Record<string, unknown>;
}

/**
 * Boundary port for publishing and consuming domain events on Redis Streams
 * (ADR-0001 / ADR-0002).
 */
export interface EventStreamPort {
  publish(
    stream: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<string>;
  ensureConsumerGroup(stream: string, group: string): Promise<void>;
  readGroup(
    stream: string,
    group: string,
    consumer: string,
    count: number,
  ): Promise<StreamMessage[]>;
  ack(stream: string, group: string, messageIds: string[]): Promise<void>;
}
