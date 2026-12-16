import { EntityManager } from 'typeorm';

export const AUDIT_PORT = Symbol('AUDIT_PORT');

export interface NewAuditLog {
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  reason: string;
  details?: Record<string, unknown> | null;
}

/**
 * Append-only audit writes. Implementations must insert through the
 * caller's EntityManager so the row commits or rolls back with the
 * caller's DB transaction (US-25). No update/delete is exposed.
 */
export interface AuditPort {
  record(manager: EntityManager, entry: NewAuditLog): Promise<void>;
}
