import { delay, readJson, sendJson } from './http.js';

const ELECTROCO_AMOUNT_DUE = '350.00';
const TIMEOUT12_DELAY_MS = 12000;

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
 */
export function createElectroCoMock() {
  const payments = [];
  const injectedSettlementLines = [];

  return {
    reset() {
      payments.length = 0;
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

      if (req.method === 'GET' && path === '/electroco/v1/settlement') {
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
