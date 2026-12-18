import { createHmac } from 'node:crypto';
import {
  centsToMoney,
  moneyToCents,
} from '../../platform/money/money';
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
   * Returns normalised rows (reference, accountRef, amount EGP string, paidAt).
   * Confined to ElectroCo adapter; not part of the shared BillerGateway port.
   */
  async fetchSettlement(date: string): Promise<
    Array<{ reference: string; accountRef: string; amount: string; paidAt: string }>
  > {
    const url = `${this.baseUrl}/electroco/v2/settlement?date=${encodeURIComponent(date)}`;
    const response = await this.request(url, 'GET');
    if (!response.ok) {
      throw new BillerUnavailableError(`ElectroCo answered HTTP ${response.status}`);
    }
    const csv = await response.text();
    const lines = csv.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) return [];
    const [header, ...rows] = lines;
    const cols = header.split(',').map((c) => c.trim());
    const idx = (name: string): number => cols.indexOf(name);
    const refI = idx('reference');
    const accountI = idx('account_ref') >= 0 ? idx('account_ref') : idx('meter_number');
    const amountI = idx('amount');
    const paidAtI = idx('paid_at');
    return rows.map((row) => {
      const parts = row.split(',');
      return {
        reference: parts[refI] ?? '',
        accountRef: parts[accountI] ?? '',
        amount: parts[amountI] ?? '',
        paidAt: parts[paidAtI] ?? '',
      };
    });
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
