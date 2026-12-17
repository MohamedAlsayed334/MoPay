import { AuditLog } from './audit-log.entity';

export const AUDIT_READ_PORT = Symbol('AUDIT_READ_PORT');

/** Read-only view of append-only audit rows (US-25). */
export interface AuditReadPort {
  list(page: number, size: number): Promise<{ items: AuditLog[]; total: number }>;
}
