import { delay, readJson, sendJson } from './http.js';

const TOPUPNET_AMOUNT_DUE = '100.00';
const DEFAULT_CALLBACK_DELAY_MS = 1000;
const TIMEOUT12_DELAY_MS = 12000;

function failureControl(ref) {
  const value = String(ref ?? '');
  if (value.includes('DOWN')) return 'DOWN';
  if (value.includes('TIMEOUT12')) return 'TIMEOUT12';
  if (value.toUpperCase().startsWith('UNKNOWN')) return 'UNKNOWN';
  return null;
}

function callbackStatus(phone) {
  return String(phone ?? '').endsWith('0000') ? 'failed' : 'success';
}

async function postCallback(url, payload) {
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    // The callback receiver may be unreachable in adapter-only tests.
  }
}

/**
 * TopUpNet: REST/JSON async mobile top-up.
 *   GET  /topupnet/v1/bills/:phone         bill inquiry
 *   POST /topupnet/v1/payments             accepts, returns "accepted", then
 *                                          POSTs a callback to callbackUrl
 *   GET  /topupnet/v1/payments/:reference  payment status (re-query)
 *
 * Controls: phone ending 0000 -> callback failed; phone containing DUPCB ->
 * the callback is sent twice; DOWN/TIMEOUT12/UNKNOWN behave like the others.
 */
export function createTopUpNetMock(options = {}) {
  const delayMs = options.callbackDelayMs ?? DEFAULT_CALLBACK_DELAY_MS;
  const payments = [];
  const timers = new Set();

  function schedule(fn, ms) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      void fn();
    }, ms);
    timer.unref?.();
    timers.add(timer);
  }

  function callbackPayload(record) {
    const status = callbackStatus(record.phone);
    return {
      reference: record.reference,
      status,
      billerReference: `TU-RCPT-${record.reference}`,
      ...(status === 'failed' ? { reason: 'TOPUPNET_FAILED' } : {}),
    };
  }

  async function deliverCallbacks(record) {
    const payload = callbackPayload(record);
    await postCallback(record.callbackUrl, payload);
    record.status = payload.status;
    if (record.phone.includes('DUPCB')) {
      await postCallback(record.callbackUrl, payload);
    }
  }

  return {
    reset() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      payments.length = 0;
    },

    async handle(req, res, url) {
      const path = url.pathname;

      const billMatch = path.match(/^\/topupnet\/v1\/bills\/([^/]+)$/);
      if (req.method === 'GET' && billMatch) {
        const phone = decodeURIComponent(billMatch[1]);
        const control = failureControl(phone);
        if (control === 'TIMEOUT12') await delay(TIMEOUT12_DELAY_MS);
        if (control === 'DOWN') {
          sendJson(res, 503, {
            code: 'BILLER_UNAVAILABLE',
            message: 'TopUpNet is down',
          });
          return true;
        }
        if (control === 'UNKNOWN') {
          sendJson(res, 404, {
            code: 'BILL_NOT_FOUND',
            message: `No TopUpNet bill for phone ${phone}`,
          });
          return true;
        }
        sendJson(res, 200, {
          phone,
          amountDue: TOPUPNET_AMOUNT_DUE,
          currency: 'EGP',
          billReference: `TU-BILL-${phone}`,
        });
        return true;
      }

      if (req.method === 'POST' && path === '/topupnet/v1/payments') {
        const body = await readJson(req);
        if (!body) {
          sendJson(res, 400, { code: 'INVALID_REQUEST', message: 'Invalid JSON body' });
          return true;
        }
        const reference = String(body.reference ?? '');
        const phone = String(body.phone ?? body.accountRef ?? '');
        const amount = String(body.amount ?? '');
        const callbackUrl = String(body.callbackUrl ?? '');
        if (!reference || !phone || !amount) {
          sendJson(res, 400, {
            code: 'INVALID_REQUEST',
            message: 'reference, phone and amount are required',
          });
          return true;
        }
        const control = failureControl(phone);
        if (control === 'TIMEOUT12') await delay(TIMEOUT12_DELAY_MS);
        if (control === 'DOWN') {
          sendJson(res, 503, {
            code: 'BILLER_UNAVAILABLE',
            message: 'TopUpNet is down',
          });
          return true;
        }
        if (control === 'REFUSE') {
          sendJson(res, 422, {
            code: 'PHONE_REFUSED',
            message: 'TopUpNet refused this phone number',
          });
          return true;
        }
        const record = {
          reference,
          phone,
          amount,
          callbackUrl,
          status: 'accepted',
          billerReference: `TU-${reference}`,
          acceptedAt: new Date().toISOString(),
        };
        payments.push(record);
        sendJson(res, 202, {
          status: 'accepted',
          reference,
          billerReference: record.billerReference,
          acceptedAt: record.acceptedAt,
        });
        if (callbackUrl) {
          schedule(() => deliverCallbacks(record), delayMs);
        }
        return true;
      }

      const statusMatch = path.match(/^\/topupnet\/v1\/payments\/([^/]+)$/);
      if (req.method === 'GET' && statusMatch) {
        const reference = decodeURIComponent(statusMatch[1]);
        const found = payments.find((p) => p.reference === reference);
        if (!found) {
          sendJson(res, 404, { code: 'NOT_FOUND', message: 'Payment not found' });
          return true;
        }
        if (found.status === 'accepted') {
          sendJson(res, 200, {
            status: 'accepted',
            reference: found.reference,
            billerReference: found.billerReference,
          });
          return true;
        }
        if (found.status === 'failed') {
          sendJson(res, 200, {
            status: 'failed',
            reference: found.reference,
            reason: 'TOPUPNET_FAILED',
          });
          return true;
        }
        sendJson(res, 200, {
          status: 'success',
          reference: found.reference,
          billerReference: `TU-RCPT-${found.reference}`,
        });
        return true;
      }

      return false;
    },
  };
}
