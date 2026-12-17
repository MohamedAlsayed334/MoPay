import { EntityManager } from 'typeorm';

export const CONFIG_WRITE_PORT = Symbol('CONFIG_WRITE_PORT');

export interface ConfigUpdateInput {
  key: string;
  value: string;
  updatedBy?: string | null;
}

export interface ConfigUpdateOutcome {
  key: string;
  oldValue: string;
  newValue: string;
}

/**
 * Write access to editable fee/limit/toggle values (config_settings).
 * Implementations must write through the caller's EntityManager so the
 * config change commits or rolls back together with the caller's DB
 * transaction and audit row (US-24/US-25). Returns null when the key
 * does not exist.
 */
export interface ConfigWritePort {
  update(
    manager: EntityManager,
    input: ConfigUpdateInput,
  ): Promise<ConfigUpdateOutcome | null>;
}
