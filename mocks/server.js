import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createAquaCoMock } from './aquaco.js';
import { createElectroCoMock } from './electroco.js';
import { createTopUpNetMock } from './topupnet.js';
import { readJson, sendJson } from './http.js';

/**
 * Independent mock billers platform (phase2-spec section 4).
 * Zero dependencies, no imports from src/. One router file per biller.
 */
export function createMockServer(options = {}) {
  const billers = [
    createElectroCoMock(),
    createAquaCoMock({ delayMs: options.aquacoDelayMs }),
    createTopUpNetMock({ callbackDelayMs: options.topupnetCallbackDelayMs }),
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { status: 'ok' });
    }
    if (req.method === 'POST' && url.pathname === '/mock/reset') {
      for (const biller of billers) biller.reset();
      return sendJson(res, 200, { status: 'ok' });
    }
    if (req.method === 'POST' && url.pathname === '/mock/electroco/settlement') {
      const body = await readJson(req);
      if (!body || !Array.isArray(body.lines)) {
        return sendJson(res, 400, {
          code: 'INVALID_REQUEST',
          message: 'lines array is required',
        });
      }
      billers[0].injectSettlementLines(body.lines);
      return sendJson(res, 200, { status: 'ok' });
    }

    for (const biller of billers) {
      if (await biller.handle(req, res, url)) return;
    }

    return sendJson(res, 404, { code: 'NOT_FOUND', message: 'Unknown mock route' });
  });

  return server;
}

const isEntryPoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  const port = Number(process.env.PORT ?? 4000);
  const aquacoDelayMs =
    process.env.AQUACO_DELAY_MS === undefined
      ? undefined
      : Number(process.env.AQUACO_DELAY_MS);
  const topupnetCallbackDelayMs =
    process.env.TOPUPNET_CALLBACK_DELAY_MS === undefined
      ? undefined
      : Number(process.env.TOPUPNET_CALLBACK_DELAY_MS);
  const server = createMockServer({ aquacoDelayMs, topupnetCallbackDelayMs });
  server.listen(port, '0.0.0.0', () => {
    console.log(`Mock billers listening on port ${port}`);
  });
}
