import { createHmac, timingSafeEqual } from 'node:crypto';
import { delay, readJson, readText, sendJson } from './http.js';

const ELECTROCO_AMOUNT_DUE = '350.00';
const ELECTROCO_V2_AMOUNT_DUE_PIASTERS = 35000;
const TIMEOUT12_DELAY_MS = 12000;

function electrocoHmacSecret() {
  return process.env.ELECTROCO_HMAC_SECRET || 'dev-electroco-secret';
}

/** v2: HMAC-SHA256 (hex) over the exact raw body; GET requests sign ''. */
function hasValidSignature(req, payload) {
  const provided = String(req.headers['x-electroco-signature'] ?? '');
  if (!provided) return false;
  const expected = createHmac('sha256', electrocoHmacSecret())
    .update(payload)
    .digest('hex');
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(expected);
  return (
    providedBuf.length === expectedBuf.length &&
    timingSafeEqual(providedBuf, expectedBuf)
  );
}

function rejectInvalidSignature(res) {
  sendJson(res, 401, {
    code: 'INVALID_SIGNATURE',
    message: 'Missing or invalid ElectroCo signature',
  });
  return true;
}

function failureControl(ref) {
  const value = String(ref ?? '');
  if (value.includes('DOWN')) return 'DOWN';
  if (value.includes('TIMEOUT12')) return 'TIMEOUT12';
  if (value.includes('REFUSE')) return 'REFUSE';
  if (value.toUpperCase().startsWith('UNKNOWN')) return 'UNKNOWN';
  return null;
}

async function respondToFailureControl(res, control, meter, refuseApplies) {
  if (control === 'TIMEOUT12') await delay(TIMEOUT12_DELAY_MS);
  if (control === 'DOWN') {
    sendJson(res, 503, {
      code: 'BILLER_UNAVAILABLE',
      message: 'ElectroCo is down',
    });
    return true;
  }
  if (control === 'UNKNOWN') {
    sendJson(res, 404, {
      code: 'BILL_NOT_FOUND',
      message: `No bill for meter ${meter}`,
    });
    return true;
  }
  if (control === 'REFUSE' && refuseApplies) {
    sendJson(res, 422, {
      code: 'ACCOUNT_REFUSED',
      message: 'ElectroCo refused the payment for this account',
    });
    return true;
  }
  return false;
}

/**
 * ElectroCo v1 (REST/JSON):
 *   GET  /electroco/v1/bills/:meter        bill inquiry
 *   POST /electroco/v1/payments            immediate confirmation
 *   GET  /electroco/v1/payments/:reference payment status (re-query)
 *   GET  /electroco/v1/settlement?date=    CSV settlement file
 *
 * ElectroCo v2 (REST/JSON, changed field names, piaster amounts,
 * HMAC-SHA256 signed body in the `x-electroco-signature` header):
 *   GET  /electroco/v2/invoices/:account_ref
 *   POST /electroco/v2/payments            { payment_ref, account_ref, amount_piasters, currency }
 *   GET  /electroco/v2/payments/:payment_ref?account_ref=
 */
export function createElectroCoMock() {
  const payments = [];
  const v2Payments = [];
  const injectedSettlementLines = [];

  return {
    reset() {
      payments.length = 0;
      v2Payments.length = 0;
      injectedSettlementLines.length = 0;
    },

    injectSettlementLines(lines) {
      for (const line of lines ?? []) {
        injectedSettlementLines.push({
          reference: String(line.reference ?? ''),
          meterNumber: String(line.meterNumber ?? line.accountRef ?? ''),
          amount: String(line.amount ?? ''),
          paidAt: String(line.paidAt ?? new Date().toISOString()),
        });
      }
    },

    async handle(req, res, url) {
      const path = url.pathname;

      const v2InvoiceMatch = path.match(/^\/electroco\/v2\/invoices\/([^/]+)$/);
      if (req.method === 'GET' && v2InvoiceMatch) {
        if (!hasValidSignature(req, '')) return rejectInvalidSignature(res);
        const accountRef = decodeURIComponent(v2InvoiceMatch[1]);
        const control = failureControl(accountRef);
        if (await respondToFailureControl(res, control, accountRef, false)) return true;
        sendJson(res, 200, {
          account_ref: accountRef,
          amount_piasters: ELECTROCO_V2_AMOUNT_DUE_PIASTERS,
          currency: 'EGP',
          invoice_ref: `EC2-INV-${accountRef}`,
          state: 'DUE',
        });
        return true;
      }

      const v2PaymentStatusMatch = path.match(/^\/electroco\/v2\/payments\/([^/]+)$/);
      if (req.method === 'GET' && v2PaymentStatusMatch) {
        if (!hasValidSignature(req, '')) return rejectInvalidSignature(res);
        const paymentRef = decodeURIComponent(v2PaymentStatusMatch[1]);
        const accountRef = String(url.searchParams.get('account_ref') ?? '');
        const control = failureControl(accountRef);
        if (await respondToFailureControl(res, control, accountRef, true)) return true;
        const found = v2Payments.find((p) => p.reference === paymentRef);
        if (!found) {
          sendJson(res, 404, { code: 'NOT_FOUND', message: 'Payment not found' });
          return true;
        }
        sendJson(res, 200, {
          state: 'CONFIRMED',
          payment_ref: found.reference,
          biller_ref: `EC2-RCPT-${found.reference}`,
          amount_piasters: found.amountPiasters,
          currency: 'EGP',
          paid_at: found.paidAt,
        });
        return true;
      }

      if (req.method === 'POST' && path === '/electroco/v2/payments') {
        const rawBody = await readText(req);
        if (!hasValidSignature(req, rawBody)) return rejectInvalidSignature(res);
        let body;
        try {
          body = rawBody ? JSON.parse(rawBody) : {};
        } catch {
          body = null;
        }
        if (!body) {
          sendJson(res, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON body' });
          return true;
        }
        const accountRef = String(body.account_ref ?? '');
        const control = failureControl(accountRef);
        if (await respondToFailureControl(res, control, accountRef, true)) return true;
        const paymentRef = String(body.payment_ref ?? '');
        if (!paymentRef || !accountRef) {
          sendJson(res, 400, {
            code: 'INVALID_REQUEST',
            message: 'payment_ref and account_ref are required',
          });
          return true;
        }
        const amountPiasters = body.amount_piasters ?? ELECTROCO_V2_AMOUNT_DUE_PIASTERS;
        if (!Number.isInteger(amountPiasters) || amountPiasters < 0) {
          sendJson(res, 400, {
            code: 'INVALID_REQUEST',
            message: 'amount_piasters must be a non-negative integer',
          });
          return true;
        }
        const paidAt = new Date().toISOString();
        v2Payments.push({
          reference: paymentRef,
          accountRef,
          amountPiasters,
          paidAt,
        });
        sendJson(res, 200, {
          state: 'CONFIRMED',
          payment_ref: paymentRef,
          biller_ref: `EC2-RCPT-${paymentRef}`,
          amount_piasters: amountPiasters,
          currency: 'EGP',
          paid_at: paidAt,
        });
        return true;
      }

      const billMatch = path.match(/^\/electroco\/v1\/bills\/([^/]+)$/);
      if (req.method === 'GET' && billMatch) {
        const meter = decodeURIComponent(billMatch[1]);
        const control = failureControl(meter);
        // Inquiry still returns the bill for REFUSE; only payment is refused.
        if (await respondToFailureControl(res, control, meter, false)) return true;
        sendJson(res, 200, {
          meterNumber: meter,
          amountDue: ELECTROCO_AMOUNT_DUE,
          currency: 'EGP',
          billReference: `EC-BILL-${meter}`,
        });
        return true;
      }

      const paymentStatusMatch = path.match(/^\/electroco\/v1\/payments\/([^/]+)$/);
      if (req.method === 'GET' && paymentStatusMatch) {
        const reference = decodeURIComponent(paymentStatusMatch[1]);
        const meter = String(url.searchParams.get('meterNumber') ?? '');
        const control = failureControl(meter);
        if (await respondToFailureControl(res, control, meter, true)) return true;
        const found = payments.find((p) => p.reference === reference);
        if (!found) {
          sendJson(res, 404, { code: 'NOT_FOUND', message: 'Payment not found' });
          return true;
        }
        sendJson(res, 200, {
          status: 'PAID',
          reference: found.reference,
          billerReference: `EC-RCPT-${found.reference}`,
          paidAmount: found.amount,
          paidAt: found.paidAt,
        });
        return true;
      }

      if (req.method === 'POST' && path === '/electroco/v1/payments') {
        const body = await readJson(req);
        if (!body) {
          sendJson(res, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON body' });
          return true;
        }
        const meter = String(body.meterNumber ?? '');
        const control = failureControl(meter);
        if (await respondToFailureControl(res, control, meter, true)) return true;
        const reference = String(body.reference ?? '');
        if (!reference || !meter) {
          sendJson(res, 400, {
            code: 'INVALID_REQUEST',
            message: 'reference and meterNumber are required',
          });
          return true;
        }
        const paidAt = new Date().toISOString();
        const paidAmount = String(body.amount ?? ELECTROCO_AMOUNT_DUE);
        payments.push({ reference, meterNumber: meter, amount: paidAmount, paidAt });
        sendJson(res, 200, {
          status: 'PAID',
          reference,
          billerReference: `EC-RCPT-${reference}`,
          paidAmount,
          paidAt,
        });
        return true;
      }

      const handleSettlement = (kind) => {
        if (!hasValidSignature(req, '')) return rejectInvalidSignature(res);
        const date = url.searchParams.get('date') ?? '';
        const rows =
          kind === 'v2'
            ? [
                ...v2Payments.map((p) => ({
                  reference: p.reference,
                  accountRef: p.accountRef,
                  amount: (p.amountPiasters / 100).toFixed(2),
                  paidAt: p.paidAt,
                })),
                ...injectedSettlementLines.map((p) => ({
                  reference: p.reference,
                  accountRef: p.meterNumber,
                  amount: p.amount,
                  paidAt: p.paidAt,
                })),
              ]
            : [...payments, ...injectedSettlementLines].map((p) => ({
                reference: p.reference,
                accountRef: p.meterNumber,
                amount: p.amount,
                paidAt: p.paidAt,
              }));
        const lines = [
          'reference,meter_number,amount,paid_at',
          ...rows
            .filter((p) => !date || p.paidAt.startsWith(date))
            .map((p) => `${p.reference},${p.accountRef},${p.amount},${p.paidAt}`),
        ];
        const csv = `${lines.join('\n')}\n`;
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-length': Buffer.byteLength(csv),
        });
        res.end(csv);
        return true;
      };

      if (req.method === 'GET' && path === '/electroco/v2/settlement') {
        return handleSettlement('v2');
      }

      if (req.method === 'GET' && path === '/electroco/v1/settlement') {
        // v1 remains unsigned for backward compat; v2 is signed.
        const date = url.searchParams.get('date') ?? '';
        const lines = [
          'reference,meter_number,amount,paid_at',
          ...[...payments, ...injectedSettlementLines]
            .filter((p) => !date || p.paidAt.startsWith(date))
            .map((p) => `${p.reference},${p.meterNumber},${p.amount},${p.paidAt}`),
        ];
        const csv = `${lines.join('\n')}\n`;
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-length': Buffer.byteLength(csv),
        });
        res.end(csv);
        return true;
      }

      return false;
    },
  };
}
