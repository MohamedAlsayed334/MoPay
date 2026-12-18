import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import { StreamMessage } from '../redis/event-stream.port';

export interface InboxRow extends ObjectLiteral {
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

/**
 * Inserts the incoming stream event into a module's inbox table keyed by
 * event_id (ADR-0002 / ADR-0003). Returns true if this worker claimed and
 * recorded the event for the first time, or false if it was already seen.
 */
export async function claimInboxEvent<T extends InboxRow>(
  dataSource: DataSource,
  entity: EntityTarget<T>,
  message: StreamMessage,
): Promise<boolean> {
  const eventId = String(message.payload?.event_id ?? '').trim();
  if (!eventId) {
    throw new Error(
      `Stream message ${message.id} (${message.eventType}) is missing payload.event_id`,
    );
  }

  return dataSource.transaction(async (manager) => {
    const result = await manager
      .createQueryBuilder()
      .insert()
      .into(entity)
      .values({
        eventId,
        eventType: message.eventType,
        payload: message.payload,
      } as never)
      .orIgnore()
      .returning('event_id')
      .execute();

    return result.identifiers.length > 0 && result.raw.length > 0;
  });
}
