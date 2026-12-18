'use strict';

/**
 * Independent mock billers platform (phase2-spec section 4).
 * Zero dependencies, no imports from src/. One namespace per biller.
 *
 * ElectroCo v1 (REST/JSON):
 *   GET  /electroco/v1/bills/:meter        bill inquiry
 *   POST /electroco/v1/payments            immediate confirmation
 *   GET  /electroco/v1/payments/:reference payment status (re-query)
 *   GET  /electroco/v1/settlement?date=    CSV settlement file
 *
 * Deterministic account-ref failure controls (substring of meter/account ref):
 *   DOWN      -> 503 unavailable
 *   TIMEOUT12 -> delay 12 seconds before answering
 *   REFUSE    -> 422 refusal with error code ACCOUNT_REFUSED
 *   UNKNOWN*  -> 404 BILL_NOT_FOUND
 *   anything else -> valid meter, 350.00 EGP due
 */

const http = require('node:http');

const ELECTROCO_AMOUNT_DUE = '350.00';
const TIMEOUT12_DELAY_MS = 12000;

function createElectroCoState() {
  return { payments: [] };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function failureControl(ref) {
  const value = String(ref ?? '');
  if (value.includes('DOWN')) return 'DOWN';
  if (value.includes('TIMEOUT12')) return 'TIMEOUT12';
  if (value.includes('REFUSE')) return 'REFUSE';
  if (value.toUpperCase().startsWith('UNKNOWN')) return 'UNKNOWN';
  return null;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function createMockServer() {
  const electroco = createElectroCoState();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    if (req.method === 'GET' && path === '/health') {
      return sendJson(res, 200, { status: 'ok' });
    }
    if (req.method === 'POST' && path === '/mock/reset') {
      electroco.payments.length = 0;
      return sendJson(res, 200, { status: 'ok' });
    }

    // ---- ElectroCo v1 ----
    const billMatch = path.match(/^\/electroco\/v1\/bills\/([^/]+)$/);
    if (req.method === 'GET' && billMatch) {
      const meter = decodeURIComponent(billMatch[1]);
      const control = failureControl(meter);
      // Inquiry still returns the bill for REFUSE; only payment is refused.
      if (await respondToFailureControl(res, control, meter, false)) return;
      return sendJson(res, 200, {
        meterNumber: meter,
        amountDue: ELECTROCO_AMOUNT_DUE,
        currency: 'EGP',
        billReference: `EC-BILL-${meter}`,
      });
    }

    const paymentStatusMatch = path.match(/^\/electroco\/v1\/payments\/([^/]+)$/);
    if (req.method === 'GET' && paymentStatusMatch) {
      const reference = decodeURIComponent(paymentStatusMatch[1]);
      const meter = String(url.searchParams.get('meterNumber') ?? '');
      const control = failureControl(meter);
      if (await respondToFailureControl(res, control, meter, true)) return;
      const found = electroco.payments.find((p) => p.reference === reference);
      if (!found) {
        return sendJson(res, 404, { code: 'NOT_FOUND', message: 'Payment not found' });
      }
      return sendJson(res, 200, {
        status: 'PAID',
        reference: found.reference,
        billerReference: `EC-RCPT-${found.reference}`,
        paidAmount: found.amount,
        paidAt: found.paidAt,
      });
    }

    if (req.method === 'POST' && path === '/electroco/v1/payments') {
      const body = await readJson(req);
      if (!body) {
        return sendJson(res, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON body' });
      }
      const meter = String(body.meterNumber ?? '');
      const control = failureControl(meter);
      if (await respondToFailureControl(res, control, meter, true)) return;
      const reference = String(body.reference ?? '');
      if (!reference || !meter) {
        return sendJson(res, 400, {
          code: 'INVALID_REQUEST',
          message: 'reference and meterNumber are required',
        });
      }
      const paidAt = new Date().toISOString();
      const paidAmount = String(body.amount ?? ELECTROCO_AMOUNT_DUE);
      electroco.payments.push({ reference, meterNumber: meter, amount: paidAmount, paidAt });
      return sendJson(res, 200, {
        status: 'PAID',
        reference,
        billerReference: `EC-RCPT-${reference}`,
        paidAmount,
        paidAt,
      });
    }

    if (req.method === 'GET' && path === '/electroco/v1/settlement') {
      const date = url.searchParams.get('date') ?? '';
      const lines = [
        'reference,meter_number,amount,paid_at',
        ...electroco.payments
          .filter((p) => !date || p.paidAt.startsWith(date))
          .map((p) => `${p.reference},${p.meterNumber},${p.amount},${p.paidAt}`),
      ];
      const csv = `${lines.join('\n')}\n`;
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-length': Buffer.byteLength(csv),
      });
      return res.end(csv);
    }

    return sendJson(res, 404, { code: 'NOT_FOUND', message: 'Unknown mock route' });
  });

  return server;
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 4000);
  const server = createMockServer();
  server.listen(port, '0.0.0.0', () => {
    // eslint-disable-next-line no-console
    console.log(`Mock billers listening on port ${port}`);
  });
}

module.exports = { createMockServer };
