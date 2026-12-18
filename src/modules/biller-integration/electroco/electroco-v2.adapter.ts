import { createHmac } from 'node:crypto';
import {
  centsToMoney,
  moneyToCents,
} from '../../platform/money/money';
import { parseSettlementCsv } from '../settlement-csv';
import { SettlementRecord } from '../settlement.port';
import {
  BillerGateway,
  BillerInquiryRequest,
  BillerInquiryResult,
  BillerPayOutcome,
  BillerPayRequest,
  BillerRequeryRequest,
  BillerUnavailableError,
  BillNotFoundError,
} from '../biller-gateway';

export interface ElectroCoV2AdapterOptions {
  baseUrl: string;
  timeoutMs?: number;
  hmacSecret?: string;
  fetchImpl?: typeof fetch;
}

/** 100 piasters = 1.00 EGP; conversion happens only inside this adapter (D-15). */
function egpToPiasters(amount: string): number {
  const piasters = moneyToCents(amount);
  const asNumber = Number(piasters);
  if (!Number.isSafeInteger(asNumber)) {
    throw new BillerUnavailableError('ElectroCo amount is out of range');
  }
  return asNumber;
}

function piastersToEgp(value: unknown): string {
  let piasters: bigint;
  if (typeof value === 'number' && Number.isInteger(value)) {
    piasters = BigInt(value);
  } else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    piasters = BigInt(value.trim());
  } else {
    throw new BillerUnavailableError('ElectroCo returned an invalid response');
  }
  if (piasters <= 0n) {
    throw new BillerUnavailableError('ElectroCo returned an invalid response');
  }
  return centsToMoney(piasters);
}

/**
 * ElectroCo v2 adapter (REST/JSON, changed field names, piaster amounts).
 *
 * Wire contract:
 *   GET  /electroco/v2/invoices/:accountRef
 *        -> { account_ref, amount_piasters, currency, invoice_ref, state }
 *   POST /electroco/v2/payments
 *        body { payment_ref, account_ref, amount_piasters, currency }
 *        -> { state, payment_ref, biller_ref, amount_piasters, currency }
 *   GET  /electroco/v2/payments/:payment_ref?account_ref=:accountRef
 *        -> same payment shape as POST
 *
 * Every request is signed with HMAC-SHA256 over the exact JSON body
 * (for GET requests the canonical signed payload is the empty string '')
 * and sent as the `x-electroco-signature` header (hex digest).
 */
export class ElectroCoV2Adapter implements BillerGateway {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly hmacSecret: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ElectroCoV2AdapterOptions) {
    this.baseUrl = String(options.baseUrl ?? '').replace(/\/+$/, '');
    this.timeoutMs =
      options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 10000;
    this.hmacSecret = String(options.hmacSecret ?? 'dev-electroco-secret');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult> {
    const url = `${this.baseUrl}/electroco/v2/invoices/${encodeURIComponent(request.accountRef)}`;
    const response = await this.request(url, 'GET');
    if (response.status === 404) {
      throw new BillNotFoundError(request.accountRef);
    }
    if (!response.ok) {
      throw new BillerUnavailableError(`ElectroCo answered HTTP ${response.status}`);
    }
    const body = await this.parseJson(response);
    return {
      amount: piastersToEgp(body.amount_piasters),
      billerReference: String(body.invoice_ref ?? ''),
    };
  }

  async pay(request: BillerPayRequest): Promise<BillerPayOutcome> {
    const amountPiasters = egpToPiasters(request.amount);
    const url = `${this.baseUrl}/electroco/v2/payments`;
    const payload = JSON.stringify({
      payment_ref: request.reference,
      account_ref: request.accountRef,
      amount_piasters: amountPiasters,
      currency: 'EGP',
    });
    let response: Response;
    try {
      response = await this.request(url, 'POST', payload);
    } catch (err) {
      if (err instanceof BillerUnavailableError) {
        return { outcome: 'TIMEOUT' };
      }
      throw err;
    }

    if (response.status === 422) {
      return { outcome: 'REFUSED', reason: 'BILLER_REFUSED' };
    }
    if (!response.ok) {
      return { outcome: 'TIMEOUT' };
    }
    const body = await this.parseJson(response);
    if (body.state === 'CONFIRMED') {
      return {
        outcome: 'CONFIRMED',
        billerReference: String(body.biller_ref ?? ''),
      };
    }
    if (body.state === 'REFUSED') {
      return {
        outcome: 'REFUSED',
        reason: String(body.reason ?? 'BILLER_REFUSED'),
      };
    }
    return { outcome: 'TIMEOUT' };
  }

  async requery(request: BillerRequeryRequest): Promise<BillerPayOutcome> {
    const url = `${this.baseUrl}/electroco/v2/payments/${encodeURIComponent(request.reference)}?account_ref=${encodeURIComponent(request.accountRef)}`;
    let response: Response;
    try {
      response = await this.request(url, 'GET');
    } catch (err) {
      if (err instanceof BillerUnavailableError) {
        return { outcome: 'TIMEOUT' };
      }
      throw err;
    }
    if (response.status === 404) {
      return { outcome: 'TIMEOUT' };
    }
    if (response.status === 422) {
      const body = await this.parseJson(response).catch(
        () => ({} as Record<string, unknown>),
      );
      return { outcome: 'REFUSED', reason: String(body.code ?? 'BILLER_REFUSED') };
    }
    if (!response.ok) {
      return { outcome: 'TIMEOUT' };
    }
    const body = await this.parseJson(response);
    if (body.state === 'CONFIRMED') {
      return {
        outcome: 'CONFIRMED',
        billerReference: String(body.biller_ref ?? ''),
      };
    }
    if (body.state === 'REFUSED') {
      return { outcome: 'REFUSED', reason: String(body.reason ?? 'BILLER_REFUSED') };
    }
    return { outcome: 'TIMEOUT' };
  }

  /**
   * v2 settlement CSV (signed GET, empty-body canonical payload).
   * Returns normalised rows; parsing/amount normalisation is shared with v1.
   */
  async fetchSettlement(date: string): Promise<SettlementRecord[]> {
    const url = `${this.baseUrl}/electroco/v2/settlement?date=${encodeURIComponent(date)}`;
    const response = await this.request(url, 'GET');
    if (!response.ok) {
      throw new BillerUnavailableError(`ElectroCo answered HTTP ${response.status}`);
    }
    return parseSettlementCsv(await response.text());
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.hmacSecret).update(payload).digest('hex');
  }

  private async request(
    url: string,
    method: string,
    body?: string,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        method,
        ...(body === undefined ? {} : { body }),
        headers: {
          'content-type': 'application/json',
          'x-electroco-signature': this.sign(body ?? ''),
        },
        signal: controller.signal,
      });
    } catch {
      throw new BillerUnavailableError();
    } finally {
      clearTimeout(timer);
    }
  }

  private async parseJson(response: Response): Promise<Record<string, unknown>> {
    try {
      return (await response.json()) as Record<string, unknown>;
    } catch {
      throw new BillerUnavailableError('ElectroCo returned an invalid response');
    }
  }
}
