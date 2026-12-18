import { assertPositiveMoney } from '../../platform/money/money';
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

export interface ElectroCoV1AdapterOptions {
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * ElectroCo v1 adapter (REST/JSON, fast, immediate confirmation).
 * Translates the ElectroCo wire contract into the BillerGateway port and
 * maps transport failures to PayLink errors/outcomes.
 */
export class ElectroCoV1Adapter implements BillerGateway {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ElectroCoV1AdapterOptions) {
    this.baseUrl = String(options.baseUrl ?? '').replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 10000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult> {
    const url = `${this.baseUrl}/electroco/v1/bills/${encodeURIComponent(request.accountRef)}`;
    const response = await this.request(url, { method: 'GET' });
    if (response.status === 404) {
      throw new BillNotFoundError(request.accountRef);
    }
    if (!response.ok) {
      throw new BillerUnavailableError(`ElectroCo answered HTTP ${response.status}`);
    }
    const body = await this.parseJson(response);
    const amount = assertPositiveMoney(String(body.amountDue ?? ''));
    return {
      amount,
      billerReference: String(body.billReference ?? ''),
    };
  }

  async pay(request: BillerPayRequest): Promise<BillerPayOutcome> {
    const url = `${this.baseUrl}/electroco/v1/payments`;
    let response: Response;
    try {
      response = await this.request(url, {
        method: 'POST',
        body: JSON.stringify({
          reference: request.reference,
          meterNumber: request.accountRef,
          amount: request.amount,
        }),
      });
    } catch (err) {
      if (err instanceof BillerUnavailableError) {
        // No clear answer from the biller: money stays held (Unknown).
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
    if (body.status !== 'PAID') {
      return { outcome: 'TIMEOUT' };
    }
    return {
      outcome: 'CONFIRMED',
      billerReference: String(body.billerReference ?? ''),
    };
  }

  async requery(request: BillerRequeryRequest): Promise<BillerPayOutcome> {
    const url = `${this.baseUrl}/electroco/v1/payments/${encodeURIComponent(request.reference)}?meterNumber=${encodeURIComponent(request.accountRef)}`;
    let response: Response;
    try {
      response = await this.request(url, { method: 'GET' });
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
      const body = await this.parseJson(response).catch(() => ({} as Record<string, unknown>));
      return { outcome: 'REFUSED', reason: String(body.code ?? 'BILLER_REFUSED') };
    }
    if (!response.ok) {
      return { outcome: 'TIMEOUT' };
    }
    const body = await this.parseJson(response);
    if (body.status === 'PAID') {
      return { outcome: 'CONFIRMED', billerReference: String(body.billerReference ?? '') };
    }
    if (body.status === 'REFUSED') {
      return { outcome: 'REFUSED', reason: String(body.reason ?? 'BILLER_REFUSED') };
    }
    return { outcome: 'TIMEOUT' };
  }

  /** US-26: GET /electroco/v1/settlement?date=YYYY-MM-DD returns CSV. */
  async fetchSettlement(date: string): Promise<SettlementRecord[]> {
    const url = `${this.baseUrl}/electroco/v1/settlement?date=${encodeURIComponent(date)}`;
    let response: Response;
    try {
      response = await this.request(url, { method: 'GET' });
    } catch (err) {
      if (err instanceof BillerUnavailableError) throw err;
      throw new BillerUnavailableError('ElectroCo settlement request failed');
    }
    if (!response.ok) {
      throw new BillerUnavailableError(
        `ElectroCo settlement answered HTTP ${response.status}`,
      );
    }
    return parseSettlementCsv(await response.text());
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        ...init,
        headers: { 'content-type': 'application/json' },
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
