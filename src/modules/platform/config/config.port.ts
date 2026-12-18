import type { EntityManager } from 'typeorm';

export const CONFIG_PORT = Symbol('CONFIG_PORT');

/**
 * Read access to editable fee/limit/toggle values (config_settings).
 * Domain services depend on this port instead of another module's
 * tables. Values are stored as strings; callers parse. Writes are
 * owned by the admin config use case (T23), not this read port.
 */
export interface ConfigPort {
  /**
   * Current value for `key`, or undefined when the key is absent.
   * Pass the caller's manager when the read is part of a transaction, so it
   * reuses that connection instead of waiting for a second one from the pool.
   */
  get(key: string, manager?: EntityManager): Promise<string | undefined>;
}
