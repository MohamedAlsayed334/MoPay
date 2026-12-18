import { assertPositiveMoney } from '../../platform/money/money';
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

export interface TopUpNetAdapterOptions {
  baseUrl: string;
  callbackUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * TopUpNet adapter (REST/JSON, asynchronous mobile top-up).
 * Pay returns ACCEPTED and the payment stays SentToBiller until TopUpNet
 * POSTs its callback to PayLink's public callback endpoint (US-14/D-11).
 */
export class TopUpNetAdapter implements BillerGateway {
  private readonly baseUrl: string;
  private readonly callbackUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: TopUpNetAdapterOptions) {
    this.baseUrl = String(options.baseUrl ?? '').replace(/\/+$/, '');
    this.callbackUrl = String(options.callbackUrl ?? '');
    this.timeoutMs =
      options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 10000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult> {
    const response = await this.request(
      `${this.baseUrl}/topupnet/v1/bills/${encodeURIComponent(request.accountRef)}`,
      { method: 'GET' },
    );
    if (response.status === 404) {
      throw new BillNotFoundError(request.accountRef);
    }
    if (!response.ok) {
      throw new BillerUnavailableError(
        `TopUpNet answered HTTP ${response.status}`,
      );
    }
    const body = await this.parseJson(response);
    return {
      amount: assertPositiveMoney(String(body.amountDue ?? '')),
      billerReference: String(body.billReference ?? ''),
    };
  }

  async pay(request: BillerPayRequest): Promise<BillerPayOutcome> {
    let response: Response;
    try {
      response = await this.request(`${this.baseUrl}/topupnet/v1/payments`, {
        method: 'POST',
        body: JSON.stringify({
          reference: request.reference,
          phone: request.accountRef,
          amount: request.amount,
          callbackUrl: this.callbackUrl,
        }),
      });
    } catch (err) {
      if (err instanceof BillerUnavailableError) {
        return { outcome: 'TIMEOUT' };
      }
      throw err;
    }

    if (response.status === 422) {
      const body = await this.parseJson(response).catch(
        () => ({} as Record<string, unknown>),
      );
      return {
        outcome: 'REFUSED',
        reason: String(body.code ?? 'BILLER_REFUSED'),
      };
    }
    if (!response.ok) {
      return { outcome: 'TIMEOUT' };
    }
    const body = await this.parseJson(response).catch(
      () => ({} as Record<string, unknown>),
    );
    return this.mapOutcome(body);
  }

  async requery(request: BillerRequeryRequest): Promise<BillerPayOutcome> {
    const url =
      `${this.baseUrl}/topupnet/v1/payments/${encodeURIComponent(request.reference)}` +
      `?phone=${encodeURIComponent(request.accountRef)}`;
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
      const body = await this.parseJson(response).catch(
        () => ({} as Record<string, unknown>),
      );
      return {
        outcome: 'REFUSED',
        reason: String(body.code ?? 'BILLER_REFUSED'),
      };
    }
    if (!response.ok) {
      return { outcome: 'TIMEOUT' };
    }
    const body = await this.parseJson(response).catch(
      () => ({} as Record<string, unknown>),
    );
    if (String(body.status ?? '').trim().toLowerCase() === 'accepted') {
      return { outcome: 'TIMEOUT' };
    }
    return this.mapOutcome(body);
  }

  private mapOutcome(body: Record<string, unknown>): BillerPayOutcome {
    const status = String(body.status ?? '').trim().toLowerCase();
    if (status === 'accepted') {
      return {
        outcome: 'ACCEPTED',
        billerReference: String(body.billerReference ?? ''),
      };
    }
    if (status === 'success' || status === 'paid' || status === 'confirmed') {
      return {
        outcome: 'CONFIRMED',
        billerReference: String(body.billerReference ?? ''),
      };
    }
    if (status === 'failed' || status === 'rejected' || status === 'refused') {
      return {
        outcome: 'REFUSED',
        reason: String(body.reason ?? body.code ?? 'BILLER_REFUSED'),
      };
    }
    return { outcome: 'TIMEOUT' };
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
      throw new BillerUnavailableError('TopUpNet returned an invalid response');
    }
  }
}
