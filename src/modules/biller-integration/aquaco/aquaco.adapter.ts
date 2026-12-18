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

export interface AquaCoAdapterOptions {
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const SOAP_NS = 'http://schemas.xmlsoap.org/soap/envelope/';

const AQUACO_ERROR_REASONS: Record<string, string> = {
  AMOUNT_EXCEEDS_BILL: 'AMOUNT_ABOVE_BILL',
  ACCOUNT_BLOCKED: 'ACCOUNT_REFUSED',
  ACCOUNT_REFUSED: 'ACCOUNT_REFUSED',
};

function escapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tagValue(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return match ? unescapeXml(match[1].trim()) : '';
}

function buildEnvelope(operation: string, fields: Record<string, string>): string {
  const body = Object.entries(fields)
    .map(([key, value]) => `<${key}>${escapeXml(value)}</${key}>`)
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soap:Envelope xmlns:soap="${SOAP_NS}"><soap:Body>` +
    `<AquaCo${operation}Request>${body}</AquaCo${operation}Request>` +
    `</soap:Body></soap:Envelope>`
  );
}

export function mapAquaCoErrorCode(code: string): string {
  return AQUACO_ERROR_REASONS[code] ?? 'BILLER_REFUSED';
}

/**
 * AquaCo adapter (SOAP-style XML over HTTP).
 * Translates the AquaCo wire contract and error codes into the
 * BillerGateway port and PayLink refusal reasons.
 */
export class AquaCoAdapter implements BillerGateway {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AquaCoAdapterOptions) {
    this.baseUrl = String(options.baseUrl ?? '').replace(/\/+$/, '');
    this.timeoutMs =
      options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 10000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult> {
    const response = await this.post(
      buildEnvelope('Inquire', { AccountRef: request.accountRef }),
    );
    const xml = await response.text();
    const errorCode = tagValue(xml, 'ErrorCode');

    if (response.status === 404 || errorCode === 'ACCOUNT_NOT_FOUND') {
      throw new BillNotFoundError(request.accountRef);
    }
    if (!response.ok || errorCode) {
      throw new BillerUnavailableError(`AquaCo answered HTTP ${response.status}`);
    }

    const amount = assertPositiveMoney(tagValue(xml, 'AmountDue'));
    return {
      amount,
      billerReference: tagValue(xml, 'BillReference'),
    };
  }

  async pay(request: BillerPayRequest): Promise<BillerPayOutcome> {
    let response: Response;
    try {
      response = await this.post(
        buildEnvelope('Pay', {
          Reference: request.reference,
          AccountRef: request.accountRef,
          Amount: request.amount,
        }),
      );
    } catch (err) {
      if (err instanceof BillerUnavailableError) {
        // No clear answer from the biller: money stays held (Unknown).
        return { outcome: 'TIMEOUT' };
      }
      throw err;
    }

    const xml = await response.text();
    const errorCode = tagValue(xml, 'ErrorCode');

    if (response.status === 422) {
      return { outcome: 'REFUSED', reason: mapAquaCoErrorCode(errorCode) };
    }
    if (!response.ok) {
      return { outcome: 'TIMEOUT' };
    }
    if (tagValue(xml, 'Status') !== 'OK') {
      return errorCode
        ? { outcome: 'REFUSED', reason: mapAquaCoErrorCode(errorCode) }
        : { outcome: 'TIMEOUT' };
    }
    return {
      outcome: 'CONFIRMED',
      billerReference: tagValue(xml, 'BillerReference'),
    };
  }

  async requery(request: BillerRequeryRequest): Promise<BillerPayOutcome> {
    let response: Response;
    try {
      response = await this.post(
        buildEnvelope('Requery', {
          Reference: request.reference,
          AccountRef: request.accountRef,
        }),
      );
    } catch (err) {
      if (err instanceof BillerUnavailableError) {
        return { outcome: 'TIMEOUT' };
      }
      throw err;
    }

    const xml = await response.text();
    const errorCode = tagValue(xml, 'ErrorCode');

    if (response.status === 404) {
      return { outcome: 'TIMEOUT' };
    }
    if (response.status === 422) {
      return { outcome: 'REFUSED', reason: mapAquaCoErrorCode(errorCode) };
    }
    if (!response.ok) {
      return { outcome: 'TIMEOUT' };
    }
    const status = tagValue(xml, 'Status');
    if (status === 'PAID' || status === 'OK') {
      return {
        outcome: 'CONFIRMED',
        billerReference: tagValue(xml, 'BillerReference'),
      };
    }
    if (status === 'REFUSED') {
      return { outcome: 'REFUSED', reason: mapAquaCoErrorCode(errorCode) || 'BILLER_REFUSED' };
    }
    return { outcome: 'TIMEOUT' };
  }

  private async post(body: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(`${this.baseUrl}/aquaco/soap`, {
        method: 'POST',
        headers: { 'content-type': 'application/xml; charset=utf-8' },
        body,
        signal: controller.signal,
      });
    } catch {
      throw new BillerUnavailableError();
    } finally {
      clearTimeout(timer);
    }
  }
}
