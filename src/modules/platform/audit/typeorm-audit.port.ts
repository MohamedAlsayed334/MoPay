import { Injectable } from '@nestjs/common';
import { AuditLog } from './audit-log.entity';
import { AuditPort, NewAuditLog } from './audit.port';
import { EntityManager } from 'typeorm';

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
    await manager.getRepository(AuditLog).save(row);
  }
}
