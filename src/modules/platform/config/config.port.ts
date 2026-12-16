export const CONFIG_PORT = Symbol('CONFIG_PORT');

/**
 * Read access to editable fee/limit/toggle values (config_settings).
 * Domain services depend on this port instead of another module's
 * tables. Values are stored as strings; callers parse. Writes are
 * owned by the admin config use case (T23), not this read port.
 */
export interface ConfigPort {
  /** Current value for `key`, or undefined when the key is absent. */
  get(key: string): Promise<string | undefined>;
}
