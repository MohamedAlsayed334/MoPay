import { BadRequestException } from '@nestjs/common';

/** String-decimal money helpers (D-15): integer bigint cents, never float. */

export function moneyToCents(value: string): bigint {
  const raw = String(value).trim();
  const negative = raw.startsWith('-');
  const abs = negative ? raw.slice(1) : raw;
  const [wholePart, fracPart = ''] = abs.split('.');
  const whole = wholePart === '' ? '0' : wholePart;
  if (!/^\d+$/.test(whole) || (fracPart !== '' && !/^\d+$/.test(fracPart))) {
    throw new BadRequestException('Invalid money amount');
  }
  if (fracPart.length > 2) {
    throw new BadRequestException('Money amounts must have at most 2 decimal places');
  }
  const frac = (fracPart + '00').slice(0, 2);
  const cents = BigInt(whole) * 100n + BigInt(frac);
  return negative ? -cents : cents;
}

export function centsToMoney(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function normalizeMoney(value: string): string {
  return centsToMoney(moneyToCents(String(value).trim()));
}

export function assertPositiveMoney(value: string): string {
  const normalized = normalizeMoney(value);
  if (moneyToCents(normalized) <= 0n) {
    throw new BadRequestException('Amount must be positive');
  }
  return normalized;
}

export function assertNonNegativeMoney(value: string): string {
  const normalized = normalizeMoney(value);
  if (moneyToCents(normalized) < 0n) {
    throw new BadRequestException('Amount must not be negative');
  }
  return normalized;
}

/** Non-negative bigint division rounded half-up (D-15). */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return remainder * 2n >= denominator ? quotient + 1n : quotient;
}

/**
 * Parses a decimal string (e.g. a percent like "1.50" or "2.25") into an
 * exact numerator/10^scale pair, without float.
 */
export function parseDecimal(value: string): { numerator: bigint; scale: number } {
  const raw = String(value).trim();
  if (raw.startsWith('-')) {
    throw new BadRequestException('Invalid money amount');
  }
  const [wholePart, fracPart = ''] = raw.split('.');
  const whole = wholePart === '' ? '0' : wholePart;
  if (!/^\d+$/.test(whole) || (fracPart !== '' && !/^\d+$/.test(fracPart))) {
    throw new BadRequestException('Invalid money amount');
  }
  return { numerator: BigInt(whole + fracPart || '0'), scale: fracPart.length };
}

/** feeCents = roundHalfUp(amountCents * percent / 100), exactly. */
export function percentOfCents(amountCents: bigint, percent: string): bigint {
  const { numerator, scale } = parseDecimal(percent);
  const denominator = 100n * 10n ** BigInt(scale);
  return divRoundHalfUp(amountCents * numerator, denominator);
}
