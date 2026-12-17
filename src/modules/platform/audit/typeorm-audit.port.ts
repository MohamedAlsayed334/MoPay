import { Injectable } from '@nestjs/common';
import { AuditLog } from './audit-log.entity';
import { AuditPort, NewAuditLog } from './audit.port';
import { EntityManager, QueryDeepPartialEntity } from 'typeorm';

@Injectable()
export class TypeOrmAuditPort implements AuditPort {
  async record(manager: EntityManager, entry: NewAuditLog): Promise<void> {
    const row = manager.create(AuditLog, {
      actorUserId: entry.actorUserId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      reason: entry.reason,
      details: entry.details ?? null,
    });
    // Insert (never save/upsert): audit rows are append-only. The cast
    // works around TypeORM's deep-partial typing for jsonb columns.
    await manager
      .createQueryBuilder()
      .insert()
      .into(AuditLog)
      .values(row as unknown as QueryDeepPartialEntity<AuditLog>)
      .execute();
  }
}
