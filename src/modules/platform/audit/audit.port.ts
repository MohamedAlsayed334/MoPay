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
 * Taking TypeORM's EntityManager in the signature is the sanctioned
 * exception to ORM-free ports (ADR 0002): it is what lets the write
 * join the caller's transaction instead of opening its own.
 */
export interface AuditPort {
  record(manager: EntityManager, entry: NewAuditLog): Promise<void>;
}
