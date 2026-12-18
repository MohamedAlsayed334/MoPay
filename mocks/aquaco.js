import { delay, readText, sendXml } from './http.js';

const AQUACO_AMOUNT_DUE = '180.00';
const AQUACO_DEFAULT_DELAY_MS = 2000;
const TIMEOUT12_DELAY_MS = 12000;
const SOAP_NS = 'http://schemas.xmlsoap.org/soap/envelope/';

function envelope(body) {
  return `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="${SOAP_NS}"><soap:Body>${body}</soap:Body></soap:Envelope>`;
}

function okResponse(body) {
  return envelope(`<AquaCoResponse><Status>OK</Status>${body}</AquaCoResponse>`);
}

function faultResponse(code, message) {
  return envelope(
    `<AquaCoFault><Status>ERROR</Status><ErrorCode>${escapeXml(code)}</ErrorCode><ErrorMessage>${escapeXml(message)}</ErrorMessage></AquaCoFault>`,
  );
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value) {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tagValue(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return match ? unescapeXml(match[1].trim()) : '';
}

function toCents(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return null;
  const [whole, frac = ''] = raw.split('.');
  return BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
}

function failureControl(ref) {
  const value = String(ref ?? '');
  if (value.includes('DOWN')) return 'DOWN';
  if (value.includes('TIMEOUT12')) return 'TIMEOUT12';
  if (value.includes('REFUSE')) return 'REFUSE';
  if (value.toUpperCase().startsWith('UNKNOWN')) return 'UNKNOWN';
  return null;
}

/**
 * AquaCo: SOAP-style XML over HTTP with 2-4 s latency.
 *   POST /aquaco/soap  with <AquaCoInquireRequest> or <AquaCoPayRequest>
 * Rejects a payment above the bill amount (AMOUNT_EXCEEDS_BILL).
 */
export function createAquaCoMock(options = {}) {
  const delayMs = options.delayMs ?? AQUACO_DEFAULT_DELAY_MS;
  const payments = [];

  return {
    reset() {
      payments.length = 0;
    },

    async handle(req, res, url) {
      if (req.method !== 'POST' || url.pathname !== '/aquaco/soap') {
        return false;
      }

      const xml = await readText(req);
      if (!xml) {
        sendXml(res, 400, faultResponse('INVALID_REQUEST', 'Empty request body'));
        return true;
      }

      const isInquire = xml.includes('<AquaCoInquireRequest');
      const isPay = xml.includes('<AquaCoPayRequest');
      const isRequery = xml.includes('<AquaCoRequeryRequest');
      const accountRef = tagValue(xml, 'AccountRef');
      const control = failureControl(accountRef);

      if (control === 'TIMEOUT12') {
        await delay(TIMEOUT12_DELAY_MS);
      } else if (delayMs > 0) {
        await delay(delayMs);
      }

      if (control === 'DOWN') {
        sendXml(
          res,
          503,
          faultResponse('BILLER_UNAVAILABLE', 'AquaCo is down'),
        );
        return true;
      }
      if (!isInquire && !isPay && !isRequery) {
        sendXml(
          res,
          400,
          faultResponse('INVALID_REQUEST', 'Unknown AquaCo operation'),
        );
        return true;
      }
      if (!accountRef) {
        sendXml(
          res,
          400,
          faultResponse('INVALID_REQUEST', 'AccountRef is required'),
        );
        return true;
      }

      if (isInquire) {
        if (control === 'UNKNOWN') {
          sendXml(
            res,
            404,
            faultResponse('ACCOUNT_NOT_FOUND', `No AquaCo bill for account ${accountRef}`),
          );
          return true;
        }
        sendXml(
          res,
          200,
          okResponse(
            `<BillReference>AQ-BILL-${escapeXml(accountRef)}</BillReference>` +
              `<AmountDue>${AQUACO_AMOUNT_DUE}</AmountDue><Currency>EGP</Currency>`,
          ),
        );
        return true;
      }

      if (isRequery) {
        const reference = tagValue(xml, 'Reference');
        if (!reference) {
          sendXml(
            res,
            400,
            faultResponse('INVALID_REQUEST', 'Reference is required'),
          );
          return true;
        }
        if (control === 'REFUSE') {
          sendXml(
            res,
            422,
            faultResponse('ACCOUNT_BLOCKED', 'AquaCo refused the payment for this account'),
          );
          return true;
        }
        const found = payments.find((p) => p.reference === reference);
        if (!found) {
          sendXml(
            res,
            404,
            faultResponse('NOT_FOUND', `No AquaCo payment for reference ${reference}`),
          );
          return true;
        }
        sendXml(
          res,
          200,
          okResponse(
            `<BillerReference>AQ-RCPT-${escapeXml(reference)}</BillerReference>` +
              `<PaidAmount>${escapeXml(found.amount)}</PaidAmount>` +
              `<PaidAt>${escapeXml(found.paidAt)}</PaidAt>`,
          ),
        );
        return true;
      }

      const reference = tagValue(xml, 'Reference');
      const amount = tagValue(xml, 'Amount');
      if (!reference || !amount) {
        sendXml(
          res,
          400,
          faultResponse('INVALID_REQUEST', 'Reference and Amount are required'),
        );
        return true;
      }
      if (control === 'UNKNOWN') {
        sendXml(
          res,
          422,
          faultResponse('ACCOUNT_NOT_FOUND', `No AquaCo account ${accountRef}`),
        );
        return true;
      }
      if (control === 'REFUSE') {
        sendXml(
          res,
          422,
          faultResponse(
            'ACCOUNT_BLOCKED',
            'AquaCo refused the payment for this account',
          ),
        );
        return true;
      }
      const amountCents = toCents(amount);
      if (amountCents === null) {
        sendXml(
          res,
          400,
          faultResponse('INVALID_REQUEST', 'Amount must be a valid money value'),
        );
        return true;
      }
      if (amountCents > toCents(AQUACO_AMOUNT_DUE)) {
        sendXml(
          res,
          422,
          faultResponse(
            'AMOUNT_EXCEEDS_BILL',
            'Payment amount is above the bill amount',
          ),
        );
        return true;
      }

      const paidAt = new Date().toISOString();
      payments.push({ reference, accountRef, amount, paidAt });
      sendXml(
        res,
        200,
        okResponse(
          `<BillerReference>AQ-RCPT-${escapeXml(reference)}</BillerReference>` +
            `<PaidAmount>${escapeXml(amount)}</PaidAmount>` +
            `<PaidAt>${paidAt}</PaidAt>`,
        ),
      );
      return true;
    },
  };
}
