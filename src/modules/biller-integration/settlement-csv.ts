import { normalizeMoney } from '../platform/money/money';
import { SettlementRecord } from './settlement.port';

const EXPECTED_HEADERS = [
  ['reference', 'meter_number', 'amount', 'paid_at'],
  ['reference', 'account_ref', 'amount', 'paid_at'],
];

/**
 * Parse the ElectroCo settlement CSV (header reference,meter_number,amount,
 * paid_at) into normalised records. Blank lines and the header are skipped;
 * amounts are canonicalised to NUMERIC(18,2) strings.
 */
export function parseSettlementCsv(csv: string): SettlementRecord[] {
  const records: SettlementRecord[] = [];
  const lines = String(csv ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (let index = 0; index < lines.length; index += 1) {
    const fields = lines[index].split(',').map((value) => value.trim());
    if (index === 0 && isHeader(fields)) continue;
    if (fields.length < 3) continue;
    const [reference, accountRef, rawAmount, paidAt] = fields;
    if (!reference || !rawAmount) continue;
    records.push({
      reference,
      accountRef: accountRef ?? '',
      amount: normalizeMoney(rawAmount),
      paidAt: paidAt ? paidAt : null,
    });
  }
  return records;
}

function isHeader(fields: string[]): boolean {
  const normalized = fields.map((f) => f.toLowerCase());
  return EXPECTED_HEADERS.some((header) =>
    header.every((column, index) => normalized[index] === column),
  );
}
