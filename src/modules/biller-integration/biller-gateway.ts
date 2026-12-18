import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';

/** US-8: the biller has no bill for this meter/account reference. */
export class BillNotFoundError extends NotFoundException {
  readonly code = 'BILL_NOT_FOUND';

  constructor(accountRef: string) {
    super({
      code: 'BILL_NOT_FOUND',
      message: `Bill not found for account ${accountRef}`,
    });
    this.name = 'BillNotFoundError';
  }
}

/** US-8: the biller cannot be reached or answers with a server error. */
export class BillerUnavailableError extends ServiceUnavailableException {
  readonly code = 'BILLER_UNAVAILABLE';

  constructor(message = 'Biller is unavailable') {
    super({ code: 'BILLER_UNAVAILABLE', message });
    this.name = 'BillerUnavailableError';
  }
}

export interface BillerInquiryRequest {
  accountRef: string;
}

export interface BillerInquiryResult {
  amount: string;
  billerReference: string;
}

export interface BillerPayRequest {
  reference: string;
  accountRef: string;
  amount: string;
}

export type BillerPayOutcome =
  | { outcome: 'CONFIRMED'; billerReference: string }
  | { outcome: 'REFUSED'; reason: string }
  | { outcome: 'TIMEOUT' }
  /** Async biller accepted the request; final outcome arrives by callback. */
  | { outcome: 'ACCEPTED'; billerReference: string };

export interface BillerRequeryRequest {
  reference: string;
  accountRef: string;
}

/**
 * Port implemented by every biller adapter (Adapter pattern, US-15).
 * Payment Processing depends only on this interface, never on a biller
 * wire format.
 */
export interface BillerGateway {
  inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult>;
  pay(request: BillerPayRequest): Promise<BillerPayOutcome>;
  /** US-13: ask the biller for the final outcome of a previously sent payment. */
  requery(request: BillerRequeryRequest): Promise<BillerPayOutcome>;
  /** US-26: normalised settlement records for a business date, when supported. */
  fetchSettlement?(date: string): Promise<import('./settlement.port').SettlementRecord[]>;
}
