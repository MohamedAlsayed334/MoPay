export const SETTLEMENT_PORT = Symbol('SETTLEMENT_PORT');

/** One normalised row from a biller settlement file (phase2-spec §4). */
export interface SettlementRecord {
  reference: string;
  accountRef: string;
  amount: string;
  paidAt: string | null;
}

/**
 * Biller Integration parses each biller's settlement format into normalised
 * records; Reconciliation compares only these records (never raw CSV).
 */
export interface SettlementPort {
  fetchSettlement(date: string, billerCode?: string): Promise<SettlementRecord[]>;
}
